import os from 'node:os'
import path from 'node:path'
import * as z from 'zod/mini'
import type {RegistryAuth} from '../docker'
import type {Host} from '../host'
import {debug, warn} from '../logger'

/**
 * A registry repository prefix for prebuilt scenario images, for example
 * `ghcr.io/owner/repo`.
 */
type ScenarioImageRegistry = {
  /**
   * The registry host and optional port, for example `ghcr.io`.
   */
  host: string
  /**
   * The full repository prefix, including the host.
   */
  repository: string
}

const REGISTRY_HOST = String.raw`(?:localhost|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?=:))(?::[0-9]+)?`
const REPOSITORY_COMPONENT = String.raw`[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*`
const ScenarioImageRegistryPattern = new RegExp(String.raw`^(?<host>${REGISTRY_HOST})(?:/${REPOSITORY_COMPONENT})*$`)

const ScenarioImageRegistrySchema = z.pipe(
  z.string().check(
    z.trim(),
    z.overwrite(value => {
      return value.replace(/\/+$/, '')
    }),
    z.regex(ScenarioImageRegistryPattern, {
      error:
        'Expected a lowercase registry repository prefix that starts with a registry host, for example ghcr.io/owner/repo',
    }),
  ),
  z.transform((repository): ScenarioImageRegistry => {
    const host = ScenarioImageRegistryPattern.exec(repository)?.groups?.host ?? repository
    return {
      host,
      repository,
    }
  }),
)

function parseScenarioImageRegistry(input: unknown): ScenarioImageRegistry {
  const result = ScenarioImageRegistrySchema.safeParse(input)
  if (!result.success) {
    throw new Error(`Invalid scenario image registry ${JSON.stringify(input)}: ${z.prettifyError(result.error)}`)
  }

  return result.data
}

type GetScenarioImageRegistryReferenceOptions = {
  registry: ScenarioImageRegistry
  scenarioId: string
  tag: string
}

function getScenarioImageRegistryReference({registry, scenarioId, tag}: GetScenarioImageRegistryReferenceOptions) {
  return `${registry.repository}/scenarios/${scenarioId}:${tag}`
}

const DockerConfigSchema = z.object({
  auths: z._default(
    z.record(
      z.string(),
      z.object({
        auth: z.optional(z.string()),
        identitytoken: z.optional(z.string()),
      }),
    ),
    {},
  ),
})

const DOCKER_HUB_HOSTS = new Set(['docker.io', 'index.docker.io', 'registry-1.docker.io'])

function getRegistryHost(address: string): string {
  const host = address
    .replace(/^[a-z]+:\/\//i, '')
    .split('/')[0]
    .toLowerCase()
  return DOCKER_HUB_HOSTS.has(host) ? 'docker.io' : host
}

type DockerConfigEnv = {
  readonly [name: string]: string | undefined
}

function getDockerConfigPath(env: DockerConfigEnv): string {
  return path.join(env.DOCKER_CONFIG ?? path.join(os.homedir(), '.docker'), 'config.json')
}

type GetRegistryAuthOptions = {
  host: Host
  registry: ScenarioImageRegistry
  env?: DockerConfigEnv
}

/**
 * Reads credentials for `registry` from the Docker client config, for example
 * after `docker login`. Only credentials stored in `auths` are supported.
 * Returns `undefined` when there are none so that registry requests are
 * anonymous.
 */
async function getRegistryAuth({
  host,
  registry,
  env = process.env,
}: GetRegistryAuthOptions): Promise<RegistryAuth | undefined> {
  const configPath = getDockerConfigPath(env)
  let contents: string
  try {
    contents = await host.fs.promises.readFile(configPath, 'utf8')
  } catch (err) {
    debug({err}, 'No Docker config found at: %s', configPath)
    return undefined
  }

  let config: z.infer<typeof DockerConfigSchema>
  try {
    config = DockerConfigSchema.parse(JSON.parse(contents))
  } catch (err) {
    warn({err}, 'Failed to parse Docker config: %s', configPath)
    return undefined
  }

  const registryHost = getRegistryHost(registry.host)
  const entry = Object.entries(config.auths).find(([address]) => {
    return getRegistryHost(address) === registryHost
  })
  if (entry === undefined) {
    debug('No Docker credentials found for registry: %s', registry.host)
    return undefined
  }

  const [serveraddress, credentials] = entry
  if (credentials.identitytoken !== undefined) {
    return {
      identitytoken: credentials.identitytoken,
      serveraddress,
    }
  }

  if (credentials.auth === undefined) {
    debug('Docker credentials for registry %s are stored outside the Docker config', registry.host)
    return undefined
  }

  const decoded = Buffer.from(credentials.auth, 'base64').toString('utf8')
  const separator = decoded.indexOf(':')
  if (separator === -1) {
    warn('Ignoring malformed Docker credentials for registry: %s', registry.host)
    return undefined
  }

  return {
    username: decoded.slice(0, separator),
    password: decoded.slice(separator + 1),
    serveraddress,
  }
}

export {getRegistryAuth, getScenarioImageRegistryReference, parseScenarioImageRegistry}
export type {ScenarioImageRegistry}
