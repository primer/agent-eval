import path from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {afterEach, expect, test, vi} from 'vitest'
import {buildImage, getImageReference} from '../docker'
import {VirtualHost} from '../host'
import {DEFAULT_DOCKER_IMAGE} from '../sandbox/constants'
import {buildScenarioImage, type Scenario} from './scenario'

vi.mock('../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../docker')>()
  return {
    ...original,
    buildImage: vi.fn<typeof original.buildImage>(async (_context, options) => {
      await Readable.from(_context).toArray()
      return {tagName: options.t}
    }),
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

test('scenario image archives use host files and exclude ignored paths', async () => {
  const host = VirtualHost.create({
    '/scenarios/example': {
      'package.json': '{"name":"example"}',
      'scenario.config.ts': 'Scenario configuration',
      '.dockerignore': 'Original ignore rules',
      Dockerfile: 'Original Dockerfile',
      src: {'index.ts': 'export const value = 1'},
      node_modules: {'dependency.js': 'Dependency'},
    },
  })
  vi.mocked(buildImage).mockImplementationOnce(async (context, options) => {
    await pipeline(context, host.archive.extract('/image-context'))
    return {tagName: options.t}
  })

  await buildScenarioImage({
    host,
    scenario: {
      id: 'example',
      directory: '/scenarios/example',
      prompt: 'Update the example',
      tags: [],
      checks: [],
      judges: [],
      image: {type: 'Default'},
    },
  })

  await expect(host.fs.promises.readFile('/image-context/Dockerfile', 'utf8')).resolves.toContain(
    `FROM ${DEFAULT_DOCKER_IMAGE}\n`,
  )
  await expect(host.fs.promises.readFile('/image-context/.dockerignore', 'utf8')).resolves.toBe(
    'Dockerfile\n.dockerignore\n',
  )
  await expect(host.fs.promises.readFile('/image-context/package.json', 'utf8')).resolves.toBe('{"name":"example"}')
  await expect(host.fs.promises.readFile('/image-context/src/index.ts', 'utf8')).resolves.toBe('export const value = 1')
  expect((await host.fs.promises.readdir('/image-context')).sort()).toEqual([
    '.dockerignore',
    'Dockerfile',
    'package.json',
    'src',
  ])
})

test.each(['Default', 'Reference', 'Build'] as const)(
  '%s images use distinct tags for identical scenarios in different build contexts',
  async type => {
    const host = VirtualHost.create({
      '/first/example/Dockerfile': 'FROM node:26-slim\nCOPY . .\n',
      '/second/example/Dockerfile': 'FROM node:26-slim\nCOPY . .\n',
    })
    const createScenario = (directory: string): Scenario => {
      return {
        id: 'example',
        directory,
        prompt: 'Update the example',
        tags: [],
        checks: [],
        judges: [],
        image:
          type === 'Build'
            ? {type, dockerfile: path.join(directory, 'Dockerfile'), context: directory, args: {}}
            : type === 'Reference'
              ? {type, name: 'node:26-slim'}
              : {type},
      }
    }

    const [first, second] = await Promise.all([
      buildScenarioImage({host, scenario: createScenario('/first/example')}),
      buildScenarioImage({host, scenario: createScenario('/second/example')}),
    ])
    const repeated = await buildScenarioImage({host, scenario: createScenario('/first/example')})

    expect(first.tagName).toMatch(/^agent-eval\/scenarios\/example:[a-f0-9]{16}$/)
    expect(first.tagName).not.toBe(second.tagName)
    expect(repeated.tagName).toBe(first.tagName)
    expect(buildImage).toHaveBeenCalledTimes(3)

    if (type === 'Build') {
      const scenario = createScenario('/first/example')
      scenario.image = {
        type,
        dockerfile: '/first/example/Dockerfile',
        context: '/second/example',
        args: {},
      }
      const differentContext = await buildScenarioImage({host, scenario})
      expect(differentContext.tagName).toBe(second.tagName)
    }
  },
)

test('scenario images owned by a run use their own tag for the same contents', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/package.json': '{"name":"example"}',
  })
  const scenario: Scenario = {
    id: 'example',
    directory: '/scenarios/example',
    prompt: 'Update the example',
    tags: [],
    checks: [],
    judges: [],
    image: {type: 'Default'},
  }

  const shared = await buildScenarioImage({host, scenario})
  const [first, second] = await Promise.all([
    buildScenarioImage({host, scenario, run: 'a1b2c3d4'}),
    buildScenarioImage({host, scenario, run: 'e5f6a7b8'}),
  ])

  expect(first.tagName).toBe(shared.tagName.replace(':', ':a1b2c3d4-'))
  expect(second.tagName).toBe(shared.tagName.replace(':', ':e5f6a7b8-'))
  expect(buildImage).toHaveBeenCalledTimes(3)
})

test('Build images pass build args and include them in the tag only when set', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'FROM node:26-slim\nARG NPM_REGISTRY\n',
  })
  const createScenario = (args: Record<string, string>): Scenario => {
    return {
      id: 'example',
      directory: '/scenarios/example',
      prompt: 'Update the example',
      tags: [],
      checks: [],
      judges: [],
      image: {
        type: 'Build',
        dockerfile: '/scenarios/example/Dockerfile',
        context: '/scenarios/example',
        args,
      },
    }
  }

  const withoutArgs = await buildScenarioImage({host, scenario: createScenario({})})
  const first = await buildScenarioImage({host, scenario: createScenario({NPM_REGISTRY: 'http://localhost:4873/'})})
  const second = await buildScenarioImage({host, scenario: createScenario({NPM_REGISTRY: 'http://localhost:4874/'})})

  expect(
    vi.mocked(buildImage).mock.calls.map(([, options]) => {
      return options
    }),
  ).toEqual([
    {t: withoutArgs.tagName},
    {buildargs: {NPM_REGISTRY: 'http://localhost:4873/'}, t: first.tagName},
    {buildargs: {NPM_REGISTRY: 'http://localhost:4874/'}, t: second.tagName},
  ])
  expect(new Set([withoutArgs.tagName, first.tagName, second.tagName]).size).toBe(3)
  expect(withoutArgs.tagName).toBe(
    getImageReference({
      name: 'agent-eval/scenarios/example',
      dockerfile: 'FROM node:26-slim\nARG NPM_REGISTRY\n',
      context: '/scenarios/example',
    }),
  )
})
