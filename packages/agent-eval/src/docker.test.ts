import {Readable} from 'node:stream'
import Docker from 'dockerode'
import {afterEach, expect, test, vi} from 'vitest'
import {buildImageFromDockerfile} from './docker'

afterEach(() => {
  vi.restoreAllMocks()
})

function mockBuildProgress(events: ReadonlyArray<Record<string, unknown>>) {
  const lines = events.map(event => {
    return `${JSON.stringify(event)}\n`
  })
  vi.spyOn(Docker.prototype, 'buildImage').mockImplementation(async () => {
    return Readable.from(lines)
  })
}

test('buildImageFromDockerfile returns the image when the build succeeds', async () => {
  mockBuildProgress([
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
})
