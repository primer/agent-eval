import os from 'node:os'
import {Readable} from 'node:stream'
import Docker from 'dockerode'
import type {StatsFs} from 'node:fs'
import {statfs} from 'node:fs/promises'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {
  buildImageFromDockerfile,
  checkContainerResources,
  createContainer,
  getRunImageLabels,
  isDockerOutOfSpaceError,
  monitorHostResources,
  pruneRunImages,
  removeContainer,
  removeImage,
} from './docker'
import * as logger from './logger'

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...original,
    statfs: vi.fn(),
  }
})

beforeEach(() => {
  vi.spyOn(Docker.prototype, 'info').mockResolvedValue({
    DockerRootDir: '/var/lib/docker',
  })
  vi.spyOn(Docker.prototype, 'listImages').mockResolvedValue([])
  vi.spyOn(Docker.prototype, 'listContainers').mockResolvedValue([])
  vi.mocked(statfs).mockResolvedValue(createStatFs({free: 10, total: 100}))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(statfs).mockReset()
})

function createStatFs({free, total}: {free: number; total: number}): StatsFs {
  return {
    type: 0,
    bsize: 4096,
    frsize: 4096,
    blocks: total,
    bfree: free,
    bavail: free,
    files: 0,
    ffree: 0,
  }
}

function mockImageRemoval(response: unknown) {
  const image = new Docker().getImage('test:latest')
  vi.spyOn(image, 'remove').mockResolvedValue(response)
  vi.spyOn(Docker.prototype, 'getImage').mockReturnValue(image)
  return image
}

function mockBuildProgress(events: ReadonlyArray<Record<string, unknown>>) {
  const lines = events.map(event => {
    return `${JSON.stringify(event)}\n`
  })
  const buildImage = vi.spyOn(Docker.prototype, 'buildImage').mockImplementation(async () => {
    return Readable.from(lines)
  })
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
    Images: [],
    Containers: [],
    Volumes: [],
    BuildCache: [],
  })
  vi.spyOn(logger, 'debug')
  return buildImage
}

test('buildImageFromDockerfile returns the image when the build succeeds', async () => {
  const buildImage = mockBuildProgress([
    {
      stream: 'Step 1/1 : FROM node\n',
    },
    {
      stream: 'Successfully tagged test:latest\n',
    },
  ])

  await expect(
    buildImageFromDockerfile('FROM node', {
      t: 'test:latest',
    }),
  ).resolves.toEqual({
    tagName: 'test:latest',
  })
  expect(buildImage).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      rm: true,
      forcerm: true,
    }),
  )
  expect(logger.debug).toHaveBeenCalledWith(
    expect.objectContaining({operation: 'build test:latest'}),
    'Docker disk usage',
  )
})

test('buildImageFromDockerfile rejects when a build step fails', async () => {
  mockBuildProgress([
    {
      stream: 'Step 1/2 : FROM node\n',
    },
    {
      errorDetail: {
        code: 1,
        message: "The command '/bin/sh -c npm install' returned a non-zero code: 1",
      },
      error: "The command '/bin/sh -c npm install' returned a non-zero code: 1",
    },
  ])

  await expect(
    buildImageFromDockerfile('FROM node\nRUN npm install', {
      t: 'test:latest',
    }),
  ).rejects.toThrow(
    "Failed to build image test:latest: The command '/bin/sh -c npm install' returned a non-zero code: 1",
  )
  expect(logger.debug).toHaveBeenCalledWith(
    expect.objectContaining({operation: 'build test:latest'}),
    'Docker disk usage',
  )
})

test.each([
  new Error('failed to apply diff: write file: no space left on device'),
  new Error('Docker returned ENOSPC'),
  new AggregateError([new Error('failed to export layer: no space left on device')]),
])('identifies Docker disk exhaustion errors', error => {
  expect(isDockerOutOfSpaceError(error)).toBe(true)
})

test('does not classify unrelated Docker build errors as disk exhaustion', () => {
  expect(isDockerOutOfSpaceError(new Error('failed to pull image'))).toBe(false)
})

test('buildImageFromDockerfile applies run labels', async () => {
  const buildImage = mockBuildProgress([])
  const labels = getRunImageLabels('run-1')

  await buildImageFromDockerfile('FROM node', {
    t: 'test:latest',
    labels,
  })

  expect(buildImage).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      labels,
      rm: true,
      forcerm: true,
    }),
  )
})

test('pruneRunImages only prunes dangling images owned by that run', async () => {
  vi.spyOn(Docker.prototype, 'pruneImages').mockResolvedValue({
    ImagesDeleted: [],
    SpaceReclaimed: 0,
  })
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
    Images: [],
    Containers: [],
    Volumes: [],
    BuildCache: [],
  })

  await pruneRunImages('run-1')

  expect(Docker.prototype.pruneImages).toHaveBeenCalledWith({
    filters: JSON.stringify({
      label: ['dev.primer.agent-eval.run=run-1'],
    }),
  })
  expect(Docker.prototype.df).toHaveBeenCalledTimes(2)
})

test('removeImage records disk usage after removal', async () => {
  const image = new Docker().getImage('test:latest')
  vi.spyOn(image, 'remove').mockResolvedValue([])
  vi.spyOn(Docker.prototype, 'getImage').mockReturnValue(image)
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
    Images: [],
    Containers: [],
    Volumes: [],
    BuildCache: [],
  })

  await removeImage({tagName: 'test:latest'})

  expect(image.remove).toHaveBeenCalledOnce()
  expect(Docker.prototype.df).toHaveBeenCalledOnce()
})

test('removeImage reports aggregate image storage without counting shared layers twice', async () => {
  const image = new Docker().getImage('test:latest')
  vi.spyOn(image, 'remove').mockResolvedValue([])
  vi.spyOn(Docker.prototype, 'getImage').mockReturnValue(image)
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 150,
    Images: [{Size: 100}, {Size: 100}],
  })
  const debug = vi.spyOn(logger, 'debug')

  await removeImage({tagName: 'test:latest'})

  expect(debug).toHaveBeenCalledWith(expect.objectContaining({images: 2, imageBytes: 150}), 'Docker disk usage')
})

test('removeImage reports disk usage from the modern Docker response', async () => {
  const image = new Docker().getImage('test:latest')
  vi.spyOn(image, 'remove').mockResolvedValue([])
  vi.spyOn(Docker.prototype, 'getImage').mockReturnValue(image)
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    ImageUsage: {TotalCount: 2, TotalSize: 150},
    ContainerUsage: {TotalCount: 3},
    VolumeUsage: {TotalCount: 4},
    BuildCacheUsage: {TotalCount: 5, TotalSize: 250},
  })
  const debug = vi.spyOn(logger, 'debug')

  await removeImage({tagName: 'test:latest'})

  expect(debug).toHaveBeenCalledWith(
    {
      operation: 'remove test:latest',
      images: 2,
      imageBytes: 150,
      containers: 3,
      volumes: 4,
      buildCache: 5,
      buildCacheBytes: 250,
      freeBytes: 10 * 4096,
      totalBytes: 100 * 4096,
    },
    'Docker disk usage',
  )
})

test('removeImage reports free and total space for the Docker data root', async () => {
  mockImageRemoval([])
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  const debug = vi.spyOn(logger, 'debug')

  await removeImage({tagName: 'test:latest'})

  expect(statfs).toHaveBeenCalledWith('/var/lib/docker')
  expect(debug).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: 'remove test:latest',
      freeBytes: 10 * 4096,
      totalBytes: 100 * 4096,
    }),
    'Docker disk usage',
  )
})

test('removeImage reports root filesystem space when the Docker data root is not on this host', async () => {
  mockImageRemoval([])
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  vi.mocked(statfs).mockImplementation(async path => {
    if (path === '/') {
      return createStatFs({free: 20, total: 200})
    }
    throw new Error(`ENOENT: no such file or directory, statfs '${String(path)}'`)
  })
  const debug = vi.spyOn(logger, 'debug')

  await removeImage({tagName: 'test:latest'})

  expect(debug).toHaveBeenCalledWith(
    expect.objectContaining({
      freeBytes: 20 * 4096,
      totalBytes: 200 * 4096,
    }),
    'Docker disk usage',
  )
})

test('removeImage reports how many tags and layers it removed', async () => {
  mockImageRemoval([{Untagged: 'test:latest'}, {Deleted: 'sha256:a'}, {Deleted: 'sha256:b'}])
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  const debug = vi.spyOn(logger, 'debug')

  await removeImage({tagName: 'test:latest'})

  expect(debug).toHaveBeenCalledWith(
    {
      image: 'test:latest',
      untagged: 1,
      deleted: 2,
    },
    'Removed Docker image',
  )
})

test('removeImage reports an image that was already removed', async () => {
  const image = mockImageRemoval([])
  vi.mocked(image.remove).mockRejectedValue(Object.assign(new Error('No such image'), {statusCode: 404}))
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  const debug = vi.spyOn(logger, 'debug')

  await removeImage({tagName: 'test:latest'})

  expect(debug).toHaveBeenCalledWith({image: 'test:latest'}, 'Docker image was already removed')
})

test('pruneRunImages reports a Docker inventory from the legacy disk usage response', async () => {
  vi.spyOn(Docker.prototype, 'pruneImages').mockResolvedValue({
    ImagesDeleted: [],
    SpaceReclaimed: 0,
  })
  vi.spyOn(Docker.prototype, 'listImages').mockResolvedValue([
    {
      Id: 'sha256:aaaaaaaaaaaa1111',
      RepoTags: ['scenario:run-1-abc'],
      Labels: {'dev.primer.agent-eval.run': 'run-1'},
      Created: 1,
      Size: 100,
      SharedSize: -1,
      Containers: -1,
    },
    {
      Id: 'sha256:bbbbbbbbbbbb2222',
      RepoTags: ['<none>:<none>'],
      Labels: null,
      Created: 2,
      Size: 300,
      SharedSize: -1,
      Containers: -1,
    },
  ] as unknown as Array<Docker.ImageInfo>)
  vi.spyOn(Docker.prototype, 'listContainers').mockResolvedValue([
    {
      Id: 'cccccccccccc3333',
      Image: 'scenario:run-1-abc',
      State: 'running',
      Status: 'Up 1 minute',
    },
  ] as unknown as Array<Docker.ContainerInfo>)
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 400,
    Images: [
      {Id: 'sha256:aaaaaaaaaaaa1111', Size: 100, SharedSize: 20, Containers: 1},
      {Id: 'sha256:bbbbbbbbbbbb2222', Size: 300, SharedSize: 250, Containers: 0},
    ],
    BuildCache: [
      {Size: 10, InUse: true},
      {Size: 5, InUse: false},
    ],
  })
  const debug = vi.spyOn(logger, 'debug')

  await pruneRunImages('run-1')

  expect(debug).toHaveBeenCalledWith(
    {
      operation: 'prune run run-1',
      images: 2,
      untaggedImages: 1,
      imagesByRun: {
        'run-1': 1,
        none: 1,
      },
      largestImages: [
        {
          id: 'aaaaaaaaaaaa',
          tags: ['scenario:run-1-abc'],
          run: 'run-1',
          created: 1,
          size: 100,
          uniqueSize: 80,
          containers: 1,
        },
        {
          id: 'bbbbbbbbbbbb',
          tags: [],
          run: undefined,
          created: 2,
          size: 300,
          uniqueSize: 50,
          containers: 0,
        },
      ],
      containers: [
        {
          id: 'cccccccccccc',
          image: 'scenario:run-1-abc',
          state: 'running',
          status: 'Up 1 minute',
        },
      ],
      buildCache: 2,
      buildCacheInUse: 1,
      buildCacheBytes: 15,
      freeBytes: 10 * 4096,
      totalBytes: 100 * 4096,
    },
    'Docker inventory',
  )
})

test('pruneRunImages reports build cache from the modern disk usage response', async () => {
  vi.spyOn(Docker.prototype, 'pruneImages').mockResolvedValue({
    ImagesDeleted: [],
    SpaceReclaimed: 0,
  })
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    ImageUsage: {TotalCount: 0, TotalSize: 0},
    ContainerUsage: {TotalCount: 0},
    VolumeUsage: {TotalCount: 0},
    BuildCacheUsage: {TotalCount: 5, TotalSize: 250},
  })
  const debug = vi.spyOn(logger, 'debug')

  await pruneRunImages('run-1')

  const inventory = debug.mock.calls.find(([, message]) => {
    return message === 'Docker inventory'
  })
  expect(inventory?.[0]).toMatchObject({
    buildCache: 5,
    buildCacheBytes: 250,
  })
  expect(inventory?.[0]).not.toHaveProperty('buildCacheInUse')
})

test('pruneRunImages continues when Docker diagnostics fail', async () => {
  vi.spyOn(Docker.prototype, 'pruneImages').mockResolvedValue({
    ImagesDeleted: [],
    SpaceReclaimed: 0,
  })
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  vi.spyOn(Docker.prototype, 'listImages').mockRejectedValue(new Error('connect ENOENT /var/run/docker.sock'))
  vi.mocked(statfs).mockRejectedValue(new Error('statfs failed'))
  const debug = vi.spyOn(logger, 'debug')
  const warn = vi.spyOn(logger, 'warn')

  await expect(pruneRunImages('run-1')).resolves.toBeUndefined()

  expect(debug).toHaveBeenCalledWith(expect.not.objectContaining({freeBytes: expect.anything()}), 'Docker disk usage')
  expect(warn).toHaveBeenCalledWith(
    {
      err: expect.any(Error),
      operation: 'prune run run-1',
    },
    'Failed to read Docker inventory',
  )
})

test('buildImageFromDockerfile reports the baseline Docker inventory once per process', async () => {
  vi.resetModules()
  const {default: FreshDocker} = await import('dockerode')
  const freshLogger = await import('./logger')
  const freshDocker = await import('./docker')
  vi.spyOn(FreshDocker.prototype, 'buildImage').mockImplementation(async () => {
    return Readable.from([])
  })
  vi.spyOn(FreshDocker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  vi.spyOn(FreshDocker.prototype, 'info').mockResolvedValue({})
  vi.spyOn(FreshDocker.prototype, 'listImages').mockResolvedValue([])
  vi.spyOn(FreshDocker.prototype, 'listContainers').mockResolvedValue([])
  const debug = vi.spyOn(freshLogger, 'debug')

  await freshDocker.buildImageFromDockerfile('FROM node', {
    t: 'a:latest',
  })
  await freshDocker.buildImageFromDockerfile('FROM node', {
    t: 'b:latest',
  })

  const inventories = debug.mock.calls.filter(([, message]) => {
    return message === 'Docker inventory'
  })
  expect(inventories).toHaveLength(1)
  expect(inventories[0]?.[0]).toMatchObject({
    operation: 'baseline',
  })
})

test.each([
  {
    resources: undefined,
    expected: {AutoRemove: true},
  },
  {
    resources: {memoryBytes: 512 * 1024 ** 2, cpus: 1.5},
    expected: {
      AutoRemove: true,
      Memory: 512 * 1024 ** 2,
      MemorySwap: 512 * 1024 ** 2,
      NanoCpus: 1_500_000_000,
    },
  },
])('createContainer applies container resource limits: $resources', async ({resources, expected}) => {
  const container = new Docker().getContainer('test')
  vi.spyOn(container, 'start').mockResolvedValue(undefined)
  vi.spyOn(container, 'remove').mockResolvedValue(undefined)
  const create = vi.spyOn(Docker.prototype, 'createContainer').mockResolvedValue(container)

  const running = await createContainer({image: {tagName: 'test'}, resources})
  await removeContainer(running)

  expect(create.mock.calls[0]![0].HostConfig).toEqual(expected)
})

test.each([
  {
    name: 'skips Docker when no limits are set',
    resources: {},
    info: undefined,
    error: undefined,
  },
  {
    name: 'accepts limits that Docker supports',
    resources: {memoryBytes: 512 * 1024 ** 2, cpus: 4},
    info: {NCPU: 4, MemoryLimit: true, SwapLimit: true, CpuCfsQuota: true},
    error: undefined,
  },
  {
    name: 'rejects memory limits that Docker would drop',
    resources: {memoryBytes: 512 * 1024 ** 2},
    info: {NCPU: 4, MemoryLimit: false},
    error: 'Cannot limit container memory because Docker does not support memory limits on this host',
  },
  {
    name: 'rejects memory limits when Docker cannot enforce the swap cap',
    resources: {memoryBytes: 512 * 1024 ** 2},
    info: {NCPU: 4, MemoryLimit: true, SwapLimit: false},
    error: 'Cannot disable container swap because Docker does not support swap limits on this host',
  },
  {
    name: 'rejects CPU limits when Docker cannot enforce CPU quotas',
    resources: {cpus: 1.5},
    info: {NCPU: 4, CpuCfsQuota: false},
    error: 'Cannot limit container CPUs because Docker does not support CPU quotas on this host',
  },
  {
    name: 'ignores unsupported swap limits when only CPUs are limited',
    resources: {cpus: 1},
    info: {NCPU: 4, SwapLimit: false, CpuCfsQuota: true},
    error: undefined,
  },
  {
    name: 'ignores unsupported CPU quotas when only memory is limited',
    resources: {memoryBytes: 512 * 1024 ** 2},
    info: {NCPU: 4, MemoryLimit: true, SwapLimit: true, CpuCfsQuota: false},
    error: undefined,
  },
  {
    name: 'accepts omitted memory capabilities when only CPUs are limited',
    resources: {cpus: 1},
    info: {NCPU: 4, CpuCfsQuota: true},
    error: undefined,
  },
  {
    name: 'rejects a memory limit when memory support is not reported',
    resources: {memoryBytes: 512 * 1024 ** 2},
    info: {NCPU: 4, SwapLimit: true},
    error: 'Cannot verify Docker memory limit support on this host',
  },
  {
    name: 'rejects a memory limit when swap support is not reported',
    resources: {memoryBytes: 512 * 1024 ** 2},
    info: {NCPU: 4, MemoryLimit: true},
    error: 'Cannot verify Docker swap limit support on this host',
  },
  {
    name: 'rejects a CPU limit when quota support is not reported',
    resources: {cpus: 1},
    info: {NCPU: 4},
    error: 'Cannot verify Docker CPU quota support on this host',
  },
  {
    name: 'rejects more CPUs than Docker has',
    resources: {cpus: 4.5},
    info: {NCPU: 4, CpuCfsQuota: true},
    error: 'Cannot limit containers to 4.5 CPUs because Docker has 4 CPUs available',
  },
])('checkContainerResources $name', async ({resources, info, error}) => {
  const getInfo = vi.mocked(Docker.prototype.info).mockResolvedValue(info)

  if (error === undefined) {
    await expect(checkContainerResources(resources)).resolves.toBeUndefined()
  } else {
    await expect(checkContainerResources(resources)).rejects.toThrow(error)
  }
  expect(getInfo).toHaveBeenCalledTimes(info === undefined ? 0 : 1)
})

test('monitorHostResources reports the lowest free memory and disk and the peak number of containers', async () => {
  vi.useFakeTimers()
  try {
    vi.spyOn(os, 'totalmem').mockReturnValue(1000)
    vi.spyOn(os, 'freemem').mockReturnValueOnce(800).mockReturnValueOnce(300).mockReturnValue(600)
    vi.mocked(statfs)
      .mockResolvedValueOnce(createStatFs({free: 50, total: 100}))
      .mockResolvedValueOnce(createStatFs({free: 70, total: 100}))
      .mockResolvedValue(createStatFs({free: 20, total: 100}))
    const containers = ['a', 'b'].map(id => {
      const container = new Docker().getContainer(id)
      vi.spyOn(container, 'start').mockResolvedValue(undefined)
      vi.spyOn(container, 'remove').mockResolvedValue(undefined)
      return container
    })
    vi.spyOn(Docker.prototype, 'createContainer')
      .mockResolvedValueOnce(containers[0]!)
      .mockResolvedValueOnce(containers[1]!)
    const info = vi.spyOn(logger, 'info')

    const monitor = monitorHostResources(1000)
    const running = [
      await createContainer({image: {tagName: 'test'}}),
      await createContainer({image: {tagName: 'test'}}),
    ]
    await vi.advanceTimersByTimeAsync(1000)
    for (const container of running) {
      await removeContainer(container)
    }
    await monitor[Symbol.asyncDispose]()

    expect(info).toHaveBeenCalledWith(
      {
        samples: 3,
        minAvailableMemoryBytes: 300,
        totalMemoryBytes: 1000,
        minFreeDiskBytes: 20 * 4096,
        totalDiskBytes: 100 * 4096,
        peakActiveContainers: 2,
      },
      'Host resource usage',
    )
  } finally {
    vi.useRealTimers()
  }
})
