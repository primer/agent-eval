import path from 'node:path'
import * as z from 'zod/mini'
import {CheckSchema, type Check} from '../check'
import {JudgeSchema, type Judge} from '../judge'
import {isPathInside} from '../path'
import {DefaultHost, type Host} from '../host'
import {info} from '../logger'
import {TreatmentSetupSchema, type TreatmentSetup} from '../treatment'
import {DEFAULT_DOCKER_IMAGE, NODE_USER} from '../sandbox/constants'
import {buildImage, getImageReference, removeImage, type ImageBuild} from '../docker'
import {removeSandboxImageBuild} from '../sandbox/images/sandbox'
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
}

const DEFAULT_DOCKERFILE = `FROM ${DEFAULT_DOCKER_IMAGE}

RUN apt-get update \\
  && apt-get install -y --no-install-recommends ca-certificates chromium curl git \\
  && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /home/sandbox/workspace
WORKDIR /home/sandbox/workspace

COPY . .
`

async function getDockerfileContents(host: Host, scenario: Scenario): Promise<string> {
  if (scenario.image.type === 'Default') {
    return DEFAULT_DOCKERFILE
  }

  if (scenario.image.type === 'Reference') {
    return `FROM ${scenario.image.name}

      RUN mkdir -p /home/sandbox/workspace
      WORKDIR /home/sandbox/workspace

      COPY . .
    `
  }

  return await host.fs.promises.readFile(scenario.image.dockerfile, 'utf8')
}

const pendingScenarioBuilds = new WeakMap<Scenario, Map<string | undefined, Promise<ImageBuild>>>()

async function buildScenarioImage({host = DefaultHost, scenario, run}: BuildScenarioImageOptions): Promise<ImageBuild> {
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
    const dockerfileContents = await getDockerfileContents(host, scenario)
    const contextDirectory = scenario.image.type === 'Build' ? scenario.image.context : scenario.directory
    const buildargs = scenario.image.type === 'Build' ? scenario.image.args : {}
    const hasBuildArgs = Object.keys(buildargs).length > 0
    const imageTag = getImageReference({
      name: `agent-eval/scenarios/${scenario.id}`,
      dockerfile: dockerfileContents,
      context: path.resolve(contextDirectory),
      buildargs,
      owner: run,
    })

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
    const context = host.archive.pack(contextDirectory, {
      finalize: false,
      ignore(filepath) {
        return ignored.has(filepath)
      },
      finish(pack) {
        pack.entry({name: 'Dockerfile'}, dockerfileContents)
        pack.entry({name: '.dockerignore'}, `Dockerfile\n.dockerignore\n`)
        pack.finalize()
      },
    })

    if (hasBuildArgs) {
      return await buildImage(context, {
        buildargs: {...buildargs},
        t: imageTag,
      })
    }

    return await buildImage(context, {
      t: imageTag,
    })
  }
  const promise = build()

  pendingRunBuilds.set(run, promise)

  return promise.finally(() => {
    pendingRunBuilds.delete(run)
  })
}

/**
 * Removes a scenario image and the sandbox image built from it. Remove the
 * sandbox image first since it depends on the scenario image.
 */
async function removeScenarioImage(image: ImageBuild): Promise<void> {
  await removeSandboxImageBuild({
    baseImage: image.tagName,
  })
  await removeImage(image)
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
