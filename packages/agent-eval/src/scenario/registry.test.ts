import {expect, test} from 'vitest'
import {VirtualHost} from '../host'
import {getRegistryAuth, getScenarioImageRegistryReference, parseScenarioImageRegistry} from './registry'

test.each([
  {
    input: 'ghcr.io/owner/repo',
    expected: {host: 'ghcr.io', repository: 'ghcr.io/owner/repo'},
  },
  {
    input: ' ghcr.io/owner/repo/ ',
    expected: {host: 'ghcr.io', repository: 'ghcr.io/owner/repo'},
  },
  {
    input: 'localhost:5000/agent-eval',
    expected: {host: 'localhost:5000', repository: 'localhost:5000/agent-eval'},
  },
  {
    input: 'registry:5000',
    expected: {host: 'registry:5000', repository: 'registry:5000'},
  },
])('parses scenario image registry $input', ({input, expected}) => {
  expect(parseScenarioImageRegistry(input)).toEqual(expected)
})

test.each(['', 'owner/repo', 'ghcr.io/Owner/repo', 'ghcr.io/owner/repo:latest', 'https://ghcr.io/owner/repo'])(
  'rejects scenario image registry %j',
  input => {
    expect(() => {
      return parseScenarioImageRegistry(input)
    }).toThrow('Invalid scenario image registry')
  },
)

test('derives scenario image registry references from the registry repository', () => {
  expect(
    getScenarioImageRegistryReference({
      registry: parseScenarioImageRegistry('ghcr.io/owner/repo'),
      scenarioId: '001-example',
      tag: '0123456789abcdef',
    }),
  ).toBe('ghcr.io/owner/repo/scenarios/001-example:0123456789abcdef')
})

function createDockerConfigHost(config: unknown) {
  return VirtualHost.create({
    '/docker/config.json': JSON.stringify(config),
  })
}

test('reads registry credentials from the Docker config', async () => {
  const host = createDockerConfigHost({
    auths: {
      'https://ghcr.io': {
        auth: Buffer.from('user:pass:word').toString('base64'),
      },
    },
  })

  await expect(
    getRegistryAuth({
      host,
      registry: parseScenarioImageRegistry('ghcr.io/owner/repo'),
      env: {DOCKER_CONFIG: '/docker'},
    }),
  ).resolves.toEqual({
    username: 'user',
    password: 'pass:word',
    serveraddress: 'https://ghcr.io',
  })
})

test('reads registry identity tokens from the Docker config', async () => {
  const host = createDockerConfigHost({
    auths: {
      'https://index.docker.io/v1/': {
        identitytoken: 'token',
      },
    },
  })

  await expect(
    getRegistryAuth({
      host,
      registry: parseScenarioImageRegistry('docker.io/owner'),
      env: {DOCKER_CONFIG: '/docker'},
    }),
  ).resolves.toEqual({
    identitytoken: 'token',
    serveraddress: 'https://index.docker.io/v1/',
  })
})

test.each([
  {
    name: 'there is no Docker config',
    host: VirtualHost.create({}),
  },
  {
    name: 'the registry has no credentials',
    host: createDockerConfigHost({auths: {'other.example.com': {auth: 'dXNlcjpwYXNz'}}}),
  },
  {
    name: 'credentials are stored in a credential helper',
    host: createDockerConfigHost({auths: {'ghcr.io': {}}, credsStore: 'desktop'}),
  },
])('uses anonymous registry requests when $name', async ({host}) => {
  await expect(
    getRegistryAuth({
      host,
      registry: parseScenarioImageRegistry('ghcr.io/owner/repo'),
      env: {DOCKER_CONFIG: '/docker'},
    }),
  ).resolves.toBeUndefined()
})
