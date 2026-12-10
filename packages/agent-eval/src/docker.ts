import {PassThrough, Readable} from 'node:stream'
import Docker from 'dockerode'
import tarStream from 'tar-stream'
import {z} from 'zod'
import {debug, error as logError, info, warn} from './logger'
import {createHash} from 'node:crypto'

const docker = new Docker()

type ImageBuildOptions = Omit<Docker.ImageBuildOptions, 't'> & {t: string}
const RUN_IMAGE_LABEL = 'dev.primer.agent-eval.run'

const LegacyDockerDiskUsageSchema = z
  .object({
    LayersSize: z.number(),
    Images: z.array(z.unknown()).default([]),
    Containers: z.array(z.unknown()).default([]),
    Volumes: z.array(z.unknown()).default([]),
    BuildCache: z.array(z.object({Size: z.number()}).passthrough()).default([]),
  })
  .passthrough()
  .transform(usage => ({
    images: usage.Images.length,
    imageBytes: usage.LayersSize,
    containers: usage.Containers.length,
    volumes: usage.Volumes.length,
    buildCache: usage.BuildCache.length,
    buildCacheBytes: usage.BuildCache.reduce((total, cache) => total + cache.Size, 0),
  }))

const DockerDiskUsageSchema = z.union([
  LegacyDockerDiskUsageSchema,
  z
    .object({
      ImageUsage: z.object({TotalCount: z.number(), TotalSize: z.number()}),
      ContainerUsage: z.object({TotalCount: z.number()}),
      VolumeUsage: z.object({TotalCount: z.number()}),
      BuildCacheUsage: z.object({TotalCount: z.number(), TotalSize: z.number()}),
    })
    .transform(usage => ({
      images: usage.ImageUsage.TotalCount,
      imageBytes: usage.ImageUsage.TotalSize,
      containers: usage.ContainerUsage.TotalCount,
      volumes: usage.VolumeUsage.TotalCount,
      buildCache: usage.BuildCacheUsage.TotalCount,
      buildCacheBytes: usage.BuildCacheUsage.TotalSize,
    })),
])

const IMAGE_BUILD: unique symbol = Symbol('IMAGE_BUILD')
type ImageBuild = {
  tagName: string
  readonly [IMAGE_BUILD]?: true
}

type BuildProgressEvent = {
  stream?: string
  error?: string
  errorDetail?: {
    message?: string
  }
}

type RegistryAuth = {
  username?: string
  password?: string
  identitytoken?: string
  serveraddress: string
}

/**
 * Waits for a Docker progress stream to finish. Docker reports failed steps as
 * progress events, not stream errors, so the first error event rejects with
 * `describeFailure` and the reported message.
 */
async function followProgress(stream: NodeJS.ReadableStream, describeFailure: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let progressError: string | undefined

    docker.modem.followProgress(
      stream,
      error => {
        if (error) {
          reject(error)
        } else if (progressError !== undefined) {
          reject(new Error(`${describeFailure}: ${progressError}`))
        } else {
          resolve()
        }
      },
      (event: BuildProgressEvent) => {
        const errorMessage = event.errorDetail?.message ?? event.error
        if (errorMessage !== undefined && progressError === undefined) {
          progressError = errorMessage
        }

        if (event.stream) {
          // Trim trailing newlines
          const message = event.stream.replace(/[\r\n]+$/, '')
          if (message) {
            debug('[docker] %s', message)
          }
        }
      },
    )
  })
}

async function buildImage(context: NodeJS.ReadableStream, options: ImageBuildOptions): Promise<ImageBuild> {
  try {
    const stream = await docker.buildImage(context, {
      ...options,
      rm: true,
      forcerm: true,
    })

    await followProgress(stream, `Failed to build image ${options.t}`)

    return {
      tagName: options.t,
    }
  } finally {
    await logDockerDiskUsage(`build ${options.t}`)
  }
}

type ImageReferenceParts = {
  repository: string
  tag: string
}

function getImageReferenceParts(reference: string): ImageReferenceParts {
  const separator = reference.lastIndexOf(':')
  if (separator === -1 || separator < reference.lastIndexOf('/')) {
    throw new Error(`Expected image reference to include a tag: ${reference}`)
  }

  return {
    repository: reference.slice(0, separator),
    tag: reference.slice(separator + 1),
  }
}

/**
 * Pulls `reference` from its registry. Credentials are sent in the registry
 * auth header, never in the query string.
 */
async function pullImage(reference: string, auth?: RegistryAuth): Promise<ImageBuild> {
  const {repository, tag} = getImageReferenceParts(reference)
  const options = {
    fromImage: repository,
    tag,
  }

  try {
    const stream = auth === undefined ? await docker.createImage(options) : await docker.createImage(auth, options)
    await followProgress(stream, `Failed to pull image ${reference}`)

    return {
      tagName: reference,
    }
  } finally {
    await logDockerDiskUsage(`pull ${reference}`)
  }
}

async function pushImage(image: ImageBuild, auth?: RegistryAuth): Promise<void> {
  const {repository, tag} = getImageReferenceParts(image.tagName)
  const stream = await docker.getImage(repository).push({
    tag,
    ...(auth === undefined ? {} : {authconfig: auth}),
  })
  await followProgress(stream, `Failed to push image ${image.tagName}`)
}

/**
 * Checks whether a registry has `reference` without pulling it. Any registry
 * error, including missing credentials, is reported as a missing image.
 */
async function hasRegistryImage(reference: string, auth?: RegistryAuth): Promise<boolean> {
  try {
    await docker.getImage(reference).distribution(auth === undefined ? {} : {authconfig: auth})
    return true
  } catch (err) {
    debug({err}, 'Registry image is not available: %s', reference)
    return false
  }
}

async function tagImage(image: ImageBuild, reference: string): Promise<ImageBuild> {
  const {repository, tag} = getImageReferenceParts(reference)
  await docker.getImage(image.tagName).tag({
    repo: repository,
    tag,
  })

  return {
    tagName: reference,
  }
}

async function buildImageFromDockerfile(dockerfile: string, options: ImageBuildOptions): Promise<ImageBuild> {
  const contents = Buffer.from(dockerfile)
  const context = tarStream.pack()
  context.entry(
    {
      name: 'Dockerfile',
      size: contents.byteLength,
    },
    contents,
  )
  context.finalize()

  return await buildImage(Readable.from(context, {objectMode: false}), {
    ...options,
    dockerfile: 'Dockerfile',
  })
}

async function getImageLabels(image: ImageBuild): Promise<Readonly<Record<string, string>>> {
  const info = await docker.getImage(image.tagName).inspect()
  return info.Config.Labels ?? {}
}

type GetImageTagOptions = {
  dockerfile: string
  context?: string
  buildargs?: Record<string, string | undefined>
  files?: Record<string, string | Buffer | undefined>
}

function getImageTag({dockerfile, context, buildargs, files}: GetImageTagOptions): string {
  const hash = createHash('sha256')

  hash.update(dockerfile).update('\0')

  if (context !== undefined) {
    hash.update(context).update('\0')
  }

  if (buildargs) {
    for (const [key, value] of Object.entries(buildargs).sort(([a], [b]) => a.localeCompare(b))) {
      if (value === undefined) {
        continue
      }

      hash.update(key).update('\0').update(value).update('\0')
    }
  }

  if (files) {
    for (const [path, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
      if (content === undefined) {
        continue
      }

      hash.update(path).update('\0').update(content).update('\0')
    }
  }

  return hash.digest('hex').slice(0, 16)
}

type GetImageReferenceOptions = GetImageTagOptions & {
  name: string
  /**
   * Prefixes the tag so that each owner has its own tag for the same image
   * contents. Removing one owner's tag leaves the image for other owners.
   */
  owner?: string
}

function getImageReference({name, owner, ...rest}: GetImageReferenceOptions) {
  const tag = getImageTag(rest)
  if (owner === undefined) {
    return `${name}:${tag}`
  }
  return `${name}:${owner}-${tag}`
}

const activeContainers = new Set<RunningContainer>()
const removedContainers = new WeakSet<Docker.Container>()
const pendingRemovals = new WeakMap()

function trackContainer(container: RunningContainer) {
  if (activeContainers.size === 0) {
    process.once('SIGINT', terminationHandlers.SIGINT)
    process.once('SIGTERM', terminationHandlers.SIGTERM)
  }

  activeContainers.add(container)
}

async function cleanupActiveContainers() {
  const results = await Promise.allSettled(
    Array.from(activeContainers).map(async container => {
      return await removeContainer(container)
    }),
  )

  const errors = results.flatMap(result => {
    if (result.status === 'rejected') {
      return result.reason
    }
    return []
  })

  if (errors.length > 0) {
    throw new AggregateError(errors, 'Failed to clean up containers')
  }
}

async function removeContainer(container: RunningContainer) {
  if (removedContainers.has(container)) {
    return
  }

  const pending = pendingRemovals.get(container)
  if (pending) {
    return pending
  }

  const remove = async () => {
    try {
      await container.remove({
        force: true,
      })
    } catch (error) {
      if (!isDockerNotFoundError(error)) {
        throw error
      }
    } finally {
      removedContainers.add(container)
      activeContainers.delete(container)

      if (activeContainers.size === 0) {
        process.removeListener('SIGINT', terminationHandlers.SIGINT)
        process.removeListener('SIGTERM', terminationHandlers.SIGTERM)
      }
    }
  }
  const promise = remove().finally(() => {
    pendingRemovals.delete(container)
  })

  pendingRemovals.set(container, promise)

  return promise
}

async function removeImage(image: ImageBuild): Promise<void> {
  try {
    await docker.getImage(image.tagName).remove()
  } catch (error) {
    if (!isDockerNotFoundError(error)) {
      throw error
    }
  } finally {
    await logDockerDiskUsage(`remove ${image.tagName}`)
  }
}

function getRunImageLabels(run: string): Record<string, string> {
  return {
    [RUN_IMAGE_LABEL]: run,
  }
}

async function pruneRunImages(run: string): Promise<void> {
  const filters = JSON.stringify({
    label: [`${RUN_IMAGE_LABEL}=${run}`],
  })
  const result = await docker.pruneImages({filters})

  info(
    {
      run,
      deleted: result.ImagesDeleted?.length ?? 0,
      spaceReclaimed: result.SpaceReclaimed ?? 0,
    },
    'Pruned dangling Docker images for run',
  )

  await logDockerDiskUsage(`prune run ${run}`)
}

async function logDockerDiskUsage(operation: string): Promise<void> {
  try {
    const usage = DockerDiskUsageSchema.parse(await docker.df())
    info(
      {
        operation,
        ...usage,
      },
      'Docker disk usage',
    )
  } catch (err) {
    warn({err, operation}, 'Failed to read Docker disk usage')
  }
}

function isDockerNotFoundError(error: unknown): boolean {
  return error instanceof Error && 'statusCode' in error && error.statusCode === 404
}

function isDockerOutOfSpaceError(error: unknown): boolean {
  if (error instanceof AggregateError) {
    return error.errors.some(isDockerOutOfSpaceError)
  }

  if (!(error instanceof Error)) {
    return false
  }

  return /(?:no space left on device|ENOSPC)/i.test(error.message)
}

const terminationHandlers = {
  SIGINT: () => {
    cleanupActiveContainers()
      .catch(error => {
        logError({err: error}, 'Failed to clean up containers during termination')
      })
      .finally(() => {
        process.exit(130)
      })
  },
  SIGTERM: () => {
    cleanupActiveContainers()
      .catch(error => {
        logError({err: error}, 'Failed to clean up containers during termination')
      })
      .finally(() => {
        process.exit(143)
      })
  },
}

type CreateContainerOptions = Omit<Docker.ContainerCreateOptions, 'Image'> & {
  image: ImageBuild
}

const RUNNING_CONTAINER: unique symbol = Symbol('RUNNING_CONTAINER')

type RunningContainer = Docker.Container & {
  readonly [RUNNING_CONTAINER]: true
}

async function createContainer({image, ...rest}: CreateContainerOptions): Promise<RunningContainer> {
  const container = await docker.createContainer({
    Image: image.tagName,
    Cmd: ['sleep', 'infinity'],
    Tty: true,
    ...rest,
    HostConfig: {
      AutoRemove: true,
      ...rest.HostConfig,
    },
  })

  try {
    await container.start()
    trackContainer(container as RunningContainer)
    return container as RunningContainer
  } catch (error) {
    try {
      await container.remove({
        force: true,
      })
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Failed to initialize and remove container', {
        cause: cleanupError,
      })
    }
    throw error
  }
}

type CommandResult = {
  stdout: string
  stderr: string
  exitCode: number
}

type ExecOptions = Docker.ExecCreateOptions & {
  container: RunningContainer
}

async function exec({container, ...rest}: ExecOptions): Promise<CommandResult> {
  const exec = await container.exec({
    ...rest,
    AttachStdout: true,
    AttachStderr: true,
  })
  const stream = await exec.start({
    hijack: true,
    stdin: false,
  })
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let capturedStdout = ''
  let capturedStderr = ''

  stdout.setEncoding('utf8').on('data', (text: string) => {
    // Trim trailing newlines
    debug('[exec] %s', text.replace(/[\r\n]+$/, ''))
    capturedStdout += text
  })

  stderr.setEncoding('utf8').on('data', (text: string) => {
    // Trim trailing newlines
    debug('[exec] %s', text.replace(/[\r\n]+$/, ''))
    capturedStderr += text
  })

  docker.modem.demuxStream(stream, stdout, stderr)

  return new Promise((resolve, reject) => {
    stream.on('end', async () => {
      stdout.end()
      stderr.end()

      try {
        const inspectInfo = await exec.inspect()
        const exitCode = inspectInfo.ExitCode ?? 0
        const result = {
          stdout: capturedStdout,
          stderr: capturedStderr,
          exitCode,
        }

        resolve(result)
      } catch (error) {
        reject(error)
      }
    })

    stream.on('error', error => {
      stdout.end()
      stderr.end()
      reject(error)
    })
  })
}

export {
  createContainer,
  removeContainer,
  buildImage,
  buildImageFromDockerfile,
  removeImage,
  getRunImageLabels,
  pruneRunImages,
  exec,
  getImageLabels,
  getImageTag,
  getImageReference,
  hasRegistryImage,
  isDockerOutOfSpaceError,
  pullImage,
  pushImage,
  tagImage,
}
export type {ImageBuild, RegistryAuth, RunningContainer}
