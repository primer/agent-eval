import {Readable} from 'node:stream'
import Docker from 'dockerode'
import {afterEach, expect, test, vi} from 'vitest'
import {
  buildImageFromDockerfile,
  getRunImageLabels,
  isDockerOutOfSpaceError,
  pruneRunImages,
  pullImage,
  removeImage,
} from './docker'
import * as logger from './logger'

afterEach(() => {
  vi.restoreAllMocks()
})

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
  expect(Docker.prototype.df).toHaveBeenCalledOnce()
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
  expect(Docker.prototype.df).toHaveBeenCalledOnce()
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
  expect(Docker.prototype.df).toHaveBeenCalledOnce()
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
  const info = vi.spyOn(logger, 'info')

  await removeImage({tagName: 'test:latest'})

  expect(info).toHaveBeenCalledWith(expect.objectContaining({images: 2, imageBytes: 150}), 'Docker disk usage')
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
  const info = vi.spyOn(logger, 'info')

  await removeImage({tagName: 'test:latest'})

  expect(info).toHaveBeenCalledWith(
    {
      operation: 'remove test:latest',
      images: 2,
      imageBytes: 150,
      containers: 3,
      volumes: 4,
      buildCache: 5,
      buildCacheBytes: 250,
    },
    'Docker disk usage',
  )
})

test('pullImage sends registry credentials in the auth header instead of the query', async () => {
  const createImage = vi.spyOn(Docker.prototype, 'createImage').mockImplementation(async () => {
    return Readable.from([`${JSON.stringify({status: 'Pull complete'})}\n`])
  })
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })
  const auth = {
    username: 'user',
    password: 'pass',
    serveraddress: 'ghcr.io',
  }

  await expect(pullImage('ghcr.io/owner/repo/scenarios/example:0123456789abcdef', auth)).resolves.toEqual({
    tagName: 'ghcr.io/owner/repo/scenarios/example:0123456789abcdef',
  })
  expect(createImage).toHaveBeenCalledWith(auth, {
    fromImage: 'ghcr.io/owner/repo/scenarios/example',
    tag: '0123456789abcdef',
  })
})

test('pullImage rejects with the error reported in pull progress', async () => {
  vi.spyOn(Docker.prototype, 'createImage').mockImplementation(async () => {
    return Readable.from([`${JSON.stringify({error: 'manifest unknown'})}\n`])
  })
  vi.spyOn(Docker.prototype, 'df').mockResolvedValue({
    LayersSize: 0,
  })

  await expect(pullImage('localhost:5000/scenarios/example:0123456789abcdef')).rejects.toThrow(
    'Failed to pull image localhost:5000/scenarios/example:0123456789abcdef: manifest unknown',
  )
})
