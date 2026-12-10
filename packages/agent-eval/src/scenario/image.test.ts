import path from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {afterEach, expect, test, vi} from 'vitest'
import {buildImage, getImageReference, removeImage} from '../docker'
import {VirtualHost} from '../host'
import {DEFAULT_DOCKER_IMAGE} from '../sandbox/constants'
import {getSandboxBaseImage, getSandboxImage, removeSandboxImage} from '../sandbox/images/sandbox'
import {buildScenarioImage, removeScenarioImage, type Scenario} from './scenario'

vi.mock('../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../docker')>()
  return {
    ...original,
    buildImage: vi.fn<typeof original.buildImage>(async (_context, options) => {
      await Readable.from(_context).toArray()
      return {tagName: options.t}
    }),
    removeImage: vi.fn<typeof original.removeImage>(async () => {}),
  }
})

vi.mock('../sandbox/images/sandbox', () => {
  return {
    getSandboxBaseImage: vi.fn(async ({baseImage}: {baseImage: string}) => {
      return {tagName: `agent-eval/sandbox-base:${baseImage}`}
    }),
    getSandboxImage: vi.fn(async ({image}: {image: {tagName: string}}) => {
      return image
    }),
    removeSandboxImage: vi.fn(async () => {}),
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

  await expect(host.fs.promises.readFile('/image-context/Dockerfile', 'utf8')).resolves.toBe(
    `FROM agent-eval/sandbox-base:${DEFAULT_DOCKER_IMAGE}\n\nCOPY --chown=node:node . .\n`,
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

test.each([
  {
    name: 'scenario-root context',
    image: {type: 'Default'} as const,
    archiveRoot: '/image-context/app',
  },
  {
    name: 'custom context',
    image: {
      type: 'Build',
      dockerfile: '/scenarios/example/Dockerfile',
      context: '/scenarios/example/app',
      args: {},
    } as const,
    archiveRoot: '/image-context',
  },
])('$name archives exclude generated directories at every depth', async ({image, archiveRoot}) => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'FROM node:26-slim\nCOPY . .\n',
    '/scenarios/example/app': {
      'package.json': '{"name":"example"}',
      node_modules: {'dependency.js': 'Dependency'},
      '.next': {server: {'page.js': 'Generated page'}},
      dist: {'index.js': 'Generated output'},
      '.cache': {'build.bin': 'Build cache'},
      '.turbo': {'cache.json': 'Turbo cache'},
      src: {'index.ts': 'export const value = 1'},
      packages: {
        ui: {
          node_modules: {'dependency.js': 'Nested dependency'},
          '.next': {server: {'page.js': 'Nested generated page'}},
          dist: {'index.js': 'Nested generated output'},
          src: {'index.ts': 'export const component = true'},
        },
      },
    },
  })
  vi.mocked(buildImage).mockImplementationOnce(async (contextStream, options) => {
    await pipeline(contextStream, host.archive.extract('/image-context'))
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
      image,
    },
  })

  for (const ignoredPath of [
    'node_modules',
    '.next',
    'dist',
    '.cache',
    '.turbo',
    'packages/ui/node_modules',
    'packages/ui/.next',
    'packages/ui/dist',
  ]) {
    expect(host.fs.existsSync(path.join(archiveRoot, ignoredPath))).toBe(false)
  }
  await expect(host.fs.promises.readFile(path.join(archiveRoot, 'src/index.ts'), 'utf8')).resolves.toBe(
    'export const value = 1',
  )
  await expect(host.fs.promises.readFile(path.join(archiveRoot, 'packages/ui/src/index.ts'), 'utf8')).resolves.toBe(
    'export const component = true',
  )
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

test('scenario images build without the layer cache', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/package.json': '{"name":"example"}',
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
    run: 'a1b2c3d4',
  })

  expect(buildImage).toHaveBeenCalledOnce()
  expect(vi.mocked(buildImage).mock.calls[0]![1].nocache).toBe(true)
})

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
  expect(
    vi.mocked(buildImage).mock.calls.map(([, options]) => {
      return options.labels
    }),
  ).toEqual([undefined, {'dev.primer.agent-eval.run': 'a1b2c3d4'}, {'dev.primer.agent-eval.run': 'e5f6a7b8'}])
  expect(getSandboxImage).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      runLabels: {'dev.primer.agent-eval.run': 'a1b2c3d4'},
    }),
  )
})

test('Reference images copy scenario files onto a sandbox base built from the referenced image', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/package.json': '{"name":"example"}',
  })
  vi.mocked(buildImage).mockImplementationOnce(async (context, options) => {
    await pipeline(context, host.archive.extract('/image-context'))
    return {tagName: options.t}
  })

  const image = await buildScenarioImage({
    host,
    scenario: {
      id: 'example',
      directory: '/scenarios/example',
      prompt: 'Update the example',
      tags: [],
      checks: [],
      judges: [],
      image: {type: 'Reference', name: 'node:24-slim'},
    },
  })

  await expect(host.fs.promises.readFile('/image-context/Dockerfile', 'utf8')).resolves.toBe(
    'FROM agent-eval/sandbox-base:node:24-slim\n\nCOPY --chown=node:node . .\n',
  )
  expect(getSandboxImage).toHaveBeenCalledWith({
    image,
    base: {tagName: 'agent-eval/sandbox-base:node:24-slim'},
    name: 'agent-eval/scenarios/example',
  })
})

test('Build images receive the default sandbox base and user build args, and include them in the tag', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'ARG AGENT_EVAL_BASE_IMAGE\nFROM ${AGENT_EVAL_BASE_IMAGE}\nARG NPM_REGISTRY\n',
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
  const base = `agent-eval/sandbox-base:${DEFAULT_DOCKER_IMAGE}`

  const first = await buildScenarioImage({host, scenario: createScenario({NPM_REGISTRY: 'http://localhost:4873/'})})
  const second = await buildScenarioImage({host, scenario: createScenario({NPM_REGISTRY: 'http://localhost:4874/'})})

  expect(
    vi.mocked(buildImage).mock.calls.map(([, options]) => {
      return options
    }),
  ).toEqual([
    {buildargs: {AGENT_EVAL_BASE_IMAGE: base, NPM_REGISTRY: 'http://localhost:4873/'}, nocache: true, t: first.tagName},
    {
      buildargs: {AGENT_EVAL_BASE_IMAGE: base, NPM_REGISTRY: 'http://localhost:4874/'},
      nocache: true,
      t: second.tagName,
    },
  ])
  expect(first.tagName).not.toBe(second.tagName)
  expect(first.tagName).toBe(
    getImageReference({
      name: 'agent-eval/scenarios/example',
      dockerfile: 'ARG AGENT_EVAL_BASE_IMAGE\nFROM ${AGENT_EVAL_BASE_IMAGE}\nARG NPM_REGISTRY\n',
      context: '/scenarios/example',
      buildargs: {AGENT_EVAL_BASE_IMAGE: base, NPM_REGISTRY: 'http://localhost:4873/'},
    }),
  )
})

test('removing a scenario image removes added sandbox layers first and keeps the sandbox base', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'FROM node:26-slim\n',
  })
  const calls: Array<string> = []
  vi.mocked(removeSandboxImage).mockImplementationOnce(async image => {
    calls.push(image.tagName)
  })
  vi.mocked(removeImage).mockImplementationOnce(async image => {
    calls.push(image.tagName)
  })
  vi.mocked(getSandboxImage).mockImplementationOnce(async ({image}) => {
    return {
      ...image,
      tagName: `${image.tagName}-sandbox`,
    } as Awaited<ReturnType<typeof getSandboxImage>>
  })

  const sandboxImage = await buildScenarioImage({
    host,
    run: 'a1b2c3d4',
    scenario: {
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
        args: {},
      },
    },
  })
  await removeScenarioImage(sandboxImage)

  expect(calls).toEqual([sandboxImage.tagName, sandboxImage.tagName.replace(/-sandbox$/, '')])
})

test('removing a scenario image preserves its source when cleanup partially fails', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'FROM node:26-slim\n',
  })
  const cleanupFailure = new Error('Failed to remove scenario image')
  vi.mocked(getSandboxImage).mockImplementationOnce(async ({image}) => {
    return {
      ...image,
      tagName: `${image.tagName}-sandbox`,
    } as Awaited<ReturnType<typeof getSandboxImage>>
  })
  vi.mocked(removeImage).mockRejectedValueOnce(cleanupFailure)

  const sandboxImage = await buildScenarioImage({
    host,
    scenario: {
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
        args: {},
      },
    },
  })

  await expect(removeScenarioImage(sandboxImage)).rejects.toBe(cleanupFailure)
  await removeScenarioImage(sandboxImage)

  expect(removeSandboxImage).toHaveBeenCalledTimes(2)
  expect(removeImage).toHaveBeenCalledTimes(2)
})

test('Build images that do not use the sandbox base skip building it', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'FROM node:26-slim\nARG NPM_REGISTRY\n',
  })

  const image = await buildScenarioImage({
    host,
    scenario: {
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
        args: {
          NPM_REGISTRY: 'http://localhost:4873/',
        },
      },
    },
  })

  expect(getSandboxBaseImage).not.toHaveBeenCalled()
  expect(vi.mocked(buildImage).mock.calls[0]![1]).toEqual({
    buildargs: {
      NPM_REGISTRY: 'http://localhost:4873/',
    },
    nocache: true,
    t: image.tagName,
  })
  expect(getSandboxImage).toHaveBeenCalledWith({
    image,
    base: undefined,
    name: 'agent-eval/scenarios/example',
  })
})

test('removes the scenario image if adding sandbox layers fails without masking the original error', async () => {
  const host = VirtualHost.create({
    '/scenarios/example/Dockerfile': 'FROM node:26-slim\n',
  })
  const sandboxFailure = new Error('Failed to add sandbox layers')
  const cleanupFailure = new Error('Failed to remove scenario image')
  vi.mocked(getSandboxImage).mockRejectedValueOnce(sandboxFailure)
  vi.mocked(removeImage).mockRejectedValueOnce(cleanupFailure)

  await expect(
    buildScenarioImage({
      host,
      scenario: {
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
          args: {},
        },
      },
    }),
  ).rejects.toBe(sandboxFailure)

  expect(removeImage).toHaveBeenCalledWith({tagName: expect.stringMatching(/^agent-eval\/scenarios\/example:/)})
})
