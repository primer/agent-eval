import {createHash} from 'node:crypto'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import tarStream from 'tar-stream'
import * as z from 'zod/mini'
import {CheckSchema, type Check} from '../check'
import {JudgeSchema, type Judge} from '../judge'
import {isPathInside} from '../path'
import {DefaultHost, type Host} from '../host'
import {info, warn} from '../logger'
import {TreatmentSetupSchema, type TreatmentSetup} from '../treatment'
import {BASE_IMAGE_BUILD_ARG, DEFAULT_DOCKER_IMAGE, NODE_USER} from '../sandbox/constants'
import {getSandboxBaseImage, getSandboxImage, removeSandboxImage, type SandboxImage} from '../sandbox/images/sandbox'
import {
  buildImage,
  getImageReference,
  getImageTag,
  getRunImageLabels,
  hasRegistryImage,
  pullImage,
  pushImage,
  removeImage,
  tagImage,
  type ImageBuild,
} from '../docker'
import {parsePackageManager} from './package-manager'
import {getRegistryAuth, getScenarioImageRegistryReference, type ScenarioImageRegistry} from './registry'

const PackageJsonSchema = z.object({
  packageManager: z.optional(z.unknown()),
  scripts: z.optional(z.record(z.string(), z.string())),
})

type Scenario = {
  id: string
  directory: string
  prompt: string
  description?: string
  tags: Array<string>
  checks: Array<Check>
  judges: Array<Judge>
  image: DockerImage
  setup?: TreatmentSetup
}

type DockerImage =
  | {type: 'Reference'; name: string}
  | {type: 'Build'; dockerfile: string; context: string; args: Readonly<Record<string, string>>}
  | {type: 'Default'}

const DockerImageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('Reference'),
    name: z.string(),
  }),
  z.object({
    type: z.literal('Build'),
    dockerfile: z.string(),
    context: z._default(z.string(), '.'),
    args: z._default(z.readonly(z.record(z.string(), z.string())), {}),
  }),
  z.object({
    type: z.literal('Default'),
  }),
]) satisfies z.ZodMiniType<DockerImage>

const ScenarioSchema = z.object({
  id: z.string(),
  directory: z.string(),
  prompt: z.string(),
  description: z.optional(z.string()),
  tags: z._default(z.array(z.string()), []),
  checks: z._default(z.array(CheckSchema), []),
  judges: z._default(z.array(JudgeSchema), []),
  image: DockerImageSchema,
  setup: z.optional(TreatmentSetupSchema),
}) satisfies z.ZodMiniType<Scenario>

function getScenarioIgnoreFiles(scenario: Scenario): Array<{filepath: string; relativePath: string}> {
  const ignored = new Map<string, string>()

  const scenarioConfigPath = path.join(scenario.directory, 'scenario.config.ts')
  ignored.set(scenarioConfigPath, 'scenario.config.ts')

  const defaultIgnored = new Set(['.cache', '.next', 'dist', '.turbo', 'node_modules'])
  for (const ignoredPath of defaultIgnored) {
    const ignoredFilePath = path.join(scenario.directory, ignoredPath)
    ignored.set(ignoredFilePath, ignoredPath)
  }

  if (scenario.image.type === 'Build' && isPathInside(scenario.directory, scenario.image.dockerfile)) {
    ignored.set(scenario.image.dockerfile, path.relative(scenario.directory, scenario.image.dockerfile))
  }

  for (const check of scenario.checks) {
    for (const file of check.files) {
      ignored.set(file.filepath, file.relativePath)
    }
  }

  for (const judge of scenario.judges) {
    for (const file of judge.files) {
      ignored.set(file.filepath, file.relativePath)
    }
  }

  return Array.from(ignored).map(([filepath, relativePath]) => {
    return {
      filepath,
      relativePath,
    }
  })
}

type BuildScenarioImageOptions = {
  host?: Host
  scenario: Scenario
  /**
   * Identifies the run that owns the image. Each run gets its own tags so that
   * removing a run's images does not affect other runs using the same Docker
   * daemon.
   */
  run?: string
  /**
   * Pulls a prebuilt scenario image from this registry before building one.
   * Falls back to a local build when the pull fails.
   */
  registry?: ScenarioImageRegistry
}

type ScenarioDockerfile = {
  contents: string
  /**
   * The sandbox base the Dockerfile builds from, when it uses one.
   */
  base?: SandboxImage
}

async function getScenarioDockerfile(host: Host, scenario: Scenario): Promise<ScenarioDockerfile> {
  if (scenario.image.type === 'Build') {
    const contents = await host.fs.promises.readFile(scenario.image.dockerfile, 'utf8')
    if (!contents.includes(BASE_IMAGE_BUILD_ARG)) {
      return {
        contents,
      }
    }

    return {
      contents,
      base: await getSandboxBaseImage({
        baseImage: DEFAULT_DOCKER_IMAGE,
      }),
    }
  }

  const base = await getSandboxBaseImage({
    baseImage: getBaseImage(scenario),
  })
  return {
    contents: `FROM ${base.tagName}

COPY --chown=node:node . .
`,
    base,
  }
}

function getBaseImage(scenario: Scenario): string {
  if (scenario.image.type === 'Reference') {
    return scenario.image.name
  }

  return DEFAULT_DOCKER_IMAGE
}

const pendingScenarioBuilds = new WeakMap<Scenario, Map<string | undefined, Promise<SandboxImage>>>()

/**
 * The scenario image that each sandbox image returned by `buildScenarioImage`
 * was created from, so that both can be removed together.
 */
const scenarioImages = new WeakMap<SandboxImage, ImageBuild>()

/**
 * Everything needed to build a scenario image or find its prebuilt copy.
 */
type ScenarioImageBuild = {
  base?: SandboxImage
  buildargs?: Record<string, string>
  createContext: () => NodeJS.ReadableStream
  dockerfile: string
  imageName: string
  /**
   * The local, run-owned tag for the scenario image.
   */
  imageTag: string
  runLabels?: Record<string, string>
  scenario: Scenario
}

async function getScenarioImageBuild(host: Host, scenario: Scenario, run?: string): Promise<ScenarioImageBuild> {
  const {contents: dockerfile, base} = await getScenarioDockerfile(host, scenario)
  const contextDirectory = scenario.image.type === 'Build' ? scenario.image.context : scenario.directory
  const buildargs =
    scenario.image.type === 'Build'
      ? {
          ...scenario.image.args,
          ...(base === undefined
            ? {}
            : {
                [BASE_IMAGE_BUILD_ARG]: base.tagName,
              }),
        }
      : undefined
  const imageName = `agent-eval/scenarios/${scenario.id}`
  const imageTag = getImageReference({
    name: imageName,
    dockerfile,
    context: path.resolve(contextDirectory),
    buildargs,
    owner: run,
  })
  const runLabels = run === undefined ? undefined : getRunImageLabels(run)

  const ignoreFiles = getScenarioIgnoreFiles(scenario)
  if (scenario.image.type === 'Build' && isPathInside(scenario.directory, scenario.image.dockerfile)) {
    ignoreFiles.push({
      filepath: scenario.image.dockerfile,
      relativePath: path.relative(scenario.directory, scenario.image.dockerfile),
    })
  }

  const ignored = new Set(
    ignoreFiles.map(ignoreFile => {
      return ignoreFile.filepath
    }),
  )
  const createContext = () => {
    return host.archive.pack(contextDirectory, {
      finalize: false,
      ignore(filepath) {
        return ignored.has(filepath)
      },
      finish(pack) {
        pack.entry({name: 'Dockerfile'}, dockerfile)
        pack.entry({name: '.dockerignore'}, `Dockerfile\n.dockerignore\n`)
        pack.finalize()
      },
    })
  }

  return {
    ...(base === undefined ? {} : {base}),
    ...(buildargs === undefined ? {} : {buildargs}),
    createContext,
    dockerfile,
    imageName,
    imageTag,
    ...(runLabels === undefined ? {} : {runLabels}),
    scenario,
  }
}

async function buildScenarioDockerImage(build: ScenarioImageBuild): Promise<ImageBuild> {
  info('Building image: %s', build.imageTag)

  return await buildImage(build.createContext(), {
    ...(build.buildargs === undefined ? {} : {buildargs: build.buildargs}),
    ...(build.runLabels === undefined ? {} : {labels: build.runLabels}),
    t: build.imageTag,
  })
}

/**
 * Hashes the files in a build context by path, type, permissions, and
 * contents. Unlike the tar stream itself, the digest does not depend on file
 * timestamps or ownership, so separate checkouts of the same files match.
 */
async function getContextDigest(context: NodeJS.ReadableStream): Promise<string> {
  const entries: Array<string> = []
  const extract = tarStream.extract()

  extract.on('entry', (header, stream, next) => {
    const hash = createHash('sha256')
    stream.on('data', chunk => {
      hash.update(chunk as Buffer)
    })
    stream.on('end', () => {
      entries.push(
        JSON.stringify([
          header.name,
          header.type,
          (header.mode ?? 0) & 0o777,
          header.linkname ?? '',
          hash.digest('hex'),
        ]),
      )
      next()
    })
  })

  await pipeline(context, extract)

  const hash = createHash('sha256')
  for (const entry of entries.sort()) {
    hash.update(entry).update('\0')
  }

  return hash.digest('hex')
}

/**
 * The registry reference for a scenario image. Unlike the local tag, it is
 * derived from the build context contents instead of its path, and does not
 * include the run, so every shard of a run derives the same reference.
 */
async function getScenarioImageBuildReference(
  build: ScenarioImageBuild,
  registry: ScenarioImageRegistry,
): Promise<string> {
  const tag = getImageTag({
    dockerfile: build.dockerfile,
    buildargs: build.buildargs,
    files: {
      context: await getContextDigest(build.createContext()),
    },
  })

  return getScenarioImageRegistryReference({
    registry,
    scenarioId: build.scenario.id,
    tag,
  })
}

type GetScenarioImageReferenceOptions = {
  host?: Host
  scenario: Scenario
  registry: ScenarioImageRegistry
}

/**
 * Derives the registry reference that `pushScenarioImage` pushes to and
 * `buildScenarioImage` pulls from.
 */
async function getScenarioImageReference({
  host = DefaultHost,
  scenario,
  registry,
}: GetScenarioImageReferenceOptions): Promise<string> {
  const build = await getScenarioImageBuild(host, scenario)
  return await getScenarioImageBuildReference(build, registry)
}

/**
 * Pulls the prebuilt image for `build` and tags it with the local, run-owned
 * tag so that removing the scenario image also removes the pulled image.
 * Returns `undefined` when the image cannot be pulled.
 */
async function pullScenarioImage(
  host: Host,
  build: ScenarioImageBuild,
  registry: ScenarioImageRegistry,
): Promise<ImageBuild | undefined> {
  let reference: string | undefined
  try {
    reference = await getScenarioImageBuildReference(build, registry)
    info('Pulling prebuilt scenario image: %s', reference)
    const pulled = await pullImage(
      reference,
      await getRegistryAuth({
        host,
        registry,
      }),
    )
    const image = await tagImage(pulled, build.imageTag)
    try {
      await removeImage(pulled)
    } catch (err) {
      warn({err}, 'Failed to remove pulled tag for scenario image: %s', reference)
    }

    return image
  } catch (err) {
    warn({err}, 'Failed to pull prebuilt scenario image, building it instead: %s', reference ?? build.scenario.id)
    return undefined
  }
}

/**
 * Builds the image used to create sandboxes for a scenario. Default and
 * Reference images, and Dockerfiles built from the sandbox base, are used
 * directly. Other Dockerfile images get the sandbox layers added on top.
 */
async function buildScenarioImage({
  host = DefaultHost,
  scenario,
  run,
  registry,
}: BuildScenarioImageOptions): Promise<SandboxImage> {
  let pendingRunBuilds = pendingScenarioBuilds.get(scenario)
  if (!pendingRunBuilds) {
    pendingRunBuilds = new Map()
    pendingScenarioBuilds.set(scenario, pendingRunBuilds)
  }

  const pendingScenarioBuild = pendingRunBuilds.get(run)
  if (pendingScenarioBuild) {
    return pendingScenarioBuild
  }

  const build = async () => {
    const scenarioImageBuild = await getScenarioImageBuild(host, scenario, run)
    const pulled = registry === undefined ? undefined : await pullScenarioImage(host, scenarioImageBuild, registry)
    const image = pulled ?? (await buildScenarioDockerImage(scenarioImageBuild))

    try {
      const sandboxImage = await getSandboxImage({
        image,
        base: scenarioImageBuild.base,
        name: scenarioImageBuild.imageName,
        ...(scenarioImageBuild.runLabels === undefined ? {} : {runLabels: scenarioImageBuild.runLabels}),
      })
      scenarioImages.set(sandboxImage, image)

      return sandboxImage
    } catch (error) {
      try {
        await removeImage(image)
      } catch (cleanupError) {
        warn(
          {err: cleanupError},
          'Failed to remove scenario image after sandbox augmentation failed: %s',
          image.tagName,
        )
      }

      throw error
    }
  }
  const promise = build()

  pendingRunBuilds.set(run, promise)

  return promise.finally(() => {
    pendingRunBuilds.delete(run)
  })
}

type PushScenarioImageOptions = {
  host?: Host
  scenario: Scenario
  registry: ScenarioImageRegistry
  /**
   * Identifies the run that owns the local build.
   */
  run?: string
}

type PushScenarioImageResult = {
  reference: string
  /**
   * Whether the image was built and pushed. `false` when the registry already
   * has the image.
   */
  pushed: boolean
}

/**
 * Builds a scenario image and pushes it to `registry` so that later runs can
 * pull it instead of building it. Skips the build when the registry already
 * has the image. Removes the local build afterwards.
 */
async function pushScenarioImage({
  host = DefaultHost,
  scenario,
  registry,
  run,
}: PushScenarioImageOptions): Promise<PushScenarioImageResult> {
  const build = await getScenarioImageBuild(host, scenario, run)
  const reference = await getScenarioImageBuildReference(build, registry)
  const auth = await getRegistryAuth({
    host,
    registry,
  })

  if (await hasRegistryImage(reference, auth)) {
    info('Registry already has scenario image: %s', reference)
    return {
      reference,
      pushed: false,
    }
  }

  const image = await buildScenarioDockerImage(build)
  try {
    const tagged = await tagImage(image, reference)
    try {
      info('Pushing scenario image: %s', reference)
      await pushImage(tagged, auth)
    } finally {
      await removeImage(tagged)
    }
  } finally {
    await removeImage(image)
  }

  return {
    reference,
    pushed: true,
  }
}

/**
 * Removes a sandbox image returned by `buildScenarioImage` and the scenario
 * image it was created from. Sandbox layers added on top of the scenario image
 * are removed first since they depend on it. The shared sandbox base is kept.
 */
async function removeScenarioImage(sandboxImage: SandboxImage): Promise<void> {
  const image = scenarioImages.get(sandboxImage) ?? sandboxImage

  if (image.tagName !== sandboxImage.tagName) {
    await removeSandboxImage(sandboxImage)
  }
  await removeImage(image)
  scenarioImages.delete(sandboxImage)
}

const defaultScenarioSetup: TreatmentSetup = async ({sandbox}) => {
  const packageJson = PackageJsonSchema.parse(JSON.parse(await sandbox.readFile('package.json')))
  const packageManager = parsePackageManager(packageJson.packageManager)
  const command = packageManager.specifier ? 'mise' : 'npm'
  const commandArgs = packageManager.specifier ? ['exec', '--', packageManager.name] : []

  info('Obfuscating package name')
  await sandbox.runCommand('npm', ['pkg', 'set', `name=example`], {
    user: NODE_USER,
  })

  info('Removing workspace dependency')
  await sandbox.runCommand('npm', ['pkg', 'delete', 'devDependencies.@primer/agent-eval'], {
    user: NODE_USER,
  })

  info('Installing dependencies')
  await sandbox.runCommand(command, [...commandArgs, 'install'], {
    user: NODE_USER,
  })

  if (packageJson.scripts?.build) {
    info('Running build script')
    await sandbox.runCommand(command, [...commandArgs, 'run', 'build'], {
      user: NODE_USER,
    })
  }
}

export {
  ScenarioSchema,
  getScenarioIgnoreFiles,
  buildScenarioImage,
  getScenarioImageReference,
  pushScenarioImage,
  removeScenarioImage,
  defaultScenarioSetup,
}
export type {Scenario}
