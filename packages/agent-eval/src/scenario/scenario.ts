import path from 'node:path'
import * as z from 'zod/mini'
import {CheckSchema, type Check} from '../check'
import {JudgeSchema, type Judge} from '../judge'
import {isPathInside} from '../path'
import {DefaultHost, type Host} from '../host'
import {info, warn} from '../logger'
import {TreatmentSetupSchema, type TreatmentSetup} from '../treatment'
import {BASE_IMAGE_BUILD_ARG, DEFAULT_DOCKER_IMAGE, NODE_USER} from '../sandbox/constants'
import {getSandboxBaseImage, getSandboxImage, removeSandboxImage, type SandboxImage} from '../sandbox/images/sandbox'
import {buildImage, getImageReference, getRunImageLabels, removeImage, type ImageBuild} from '../docker'
import {parsePackageManager} from './package-manager'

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

const defaultIgnored = new Set(['.cache', '.next', 'dist', '.turbo', 'node_modules'])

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
 * Builds the image used to create sandboxes for a scenario. Default and
 * Reference images, and Dockerfiles built from the sandbox base, are used
 * directly. Other Dockerfile images get the sandbox layers added on top.
 */
async function buildScenarioImage({
  host = DefaultHost,
  scenario,
  run,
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
    const {contents: dockerfileContents, base} = await getScenarioDockerfile(host, scenario)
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
      dockerfile: dockerfileContents,
      context: path.resolve(contextDirectory),
      buildargs,
      owner: run,
    })
    const runLabels = run === undefined ? undefined : getRunImageLabels(run)

    info('Building image: %s', imageTag)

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
    const resolvedContextDirectory = path.resolve(contextDirectory)
    const context = host.archive.pack(contextDirectory, {
      finalize: false,
      ignore(filepath) {
        if (ignored.has(filepath)) {
          return true
        }

        const absoluteFilepath = path.isAbsolute(filepath) ? filepath : path.resolve(resolvedContextDirectory, filepath)
        if (!isPathInside(resolvedContextDirectory, absoluteFilepath)) {
          return false
        }

        const relativeFilepath = path.relative(resolvedContextDirectory, absoluteFilepath)
        return (
          relativeFilepath.split(path.sep).some(pathSegment => defaultIgnored.has(pathSegment)) &&
          host.fs.lstatSync(absoluteFilepath).isDirectory()
        )
      },
      finish(pack) {
        pack.entry({name: 'Dockerfile'}, dockerfileContents)
        pack.entry({name: '.dockerignore'}, `Dockerfile\n.dockerignore\n`)
        pack.finalize()
      },
    })

    const image = await buildImage(context, {
      ...(buildargs === undefined ? {} : {buildargs}),
      ...(runLabels === undefined ? {} : {labels: runLabels}),
      // Scenario images share leading layers in the classic builder cache, so
      // removing one image can orphan the unlabeled intermediate layers of
      // another, which `pruneRunImages` then misses
      nocache: true,
      t: imageTag,
    })

    try {
      const sandboxImage = await getSandboxImage({
        image,
        base,
        name: imageName,
        ...(runLabels === undefined ? {} : {runLabels}),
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

export {ScenarioSchema, getScenarioIgnoreFiles, buildScenarioImage, removeScenarioImage, defaultScenarioSetup}
export type {Scenario}
