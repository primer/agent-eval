import {PassThrough, Readable} from 'node:stream'
import Docker from 'dockerode'
import tarStream from 'tar-stream'
import {z} from 'zod'
import {debug, error as logError, info, warn} from './logger'
import {createHash} from 'node:crypto'
import {statfs} from 'node:fs/promises'
import {createWriteStream} from 'node:fs'
import os from 'node:os'
import {pipeline} from 'node:stream/promises'
import type {ContainerResources} from './sandbox/types'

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

const DockerInfoSchema = z
  .object({
    DockerRootDir: z.string().min(1).catch('/'),
  })
  .passthrough()

const ImageRemovalSchema = z
  .array(
    z
      .object({
        Untagged: z.string().optional(),
        Deleted: z.string().optional(),
      })
      .passthrough(),
  )
  .catch([])
  .transform(entries => {
    return {
      untagged: entries.filter(entry => {
        return entry.Untagged !== undefined
      }).length,
      deleted: entries.filter(entry => {
        return entry.Deleted !== undefined
      }).length,
    }
  })

const ImageSizeSchema = z
  .object({
    Id: z.string(),
    Size: z.number().default(0),
    // Docker reports -1 when it has not calculated the shared size
    SharedSize: z.number().default(-1),
    Containers: z.number().default(-1),
  })
  .passthrough()

const ImageSummarySchema = ImageSizeSchema.extend({
  RepoTags: z
    .array(z.string())
    .nullish()
    .transform(tags => {
      return (tags ?? []).filter(tag => {
        return tag !== '<none>:<none>'
      })
    }),
  Labels: z
    .record(z.string(), z.string())
    .nullish()
    .transform(labels => {
      return labels ?? {}
    }),
  Created: z.number().default(0),
})

const ContainerSummarySchema = z
  .object({
    Id: z.string(),
    Image: z.string().default(''),
    State: z.string().default(''),
    Status: z.string().default(''),
  })
  .passthrough()
  .transform(container => {
    return {
      id: container.Id.slice(0, 12),
      image: container.Image,
      state: container.State,
      status: container.Status,
    }
  })

type DockerBuildCacheInventory = {
  buildCache: number
  buildCacheBytes: number
  buildCacheInUse?: number
}

const DockerInventoryUsageSchema = z
  .object({
    Images: z
      .array(ImageSizeSchema)
      .nullish()
      .transform(images => {
        return images ?? []
      }),
    BuildCache: z
      .array(
        z
          .object({
            Size: z.number().default(0),
            InUse: z.boolean().default(false),
          })
          .passthrough(),
      )
      .nullish(),
    BuildCacheUsage: z
      .object({
        TotalCount: z.number().default(0),
        TotalSize: z.number().default(0),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough()
  .transform(usage => {
    let buildCache: DockerBuildCacheInventory = {
      buildCache: usage.BuildCacheUsage?.TotalCount ?? 0,
      buildCacheBytes: usage.BuildCacheUsage?.TotalSize ?? 0,
    }
    if (usage.BuildCache) {
      buildCache = {
        buildCache: usage.BuildCache.length,
        buildCacheInUse: usage.BuildCache.filter(entry => {
          return entry.InUse
        }).length,
        buildCacheBytes: usage.BuildCache.reduce((total, entry) => {
          return total + entry.Size
        }, 0),
      }
    }

    return {
      imageSizes: new Map(
        usage.Images.map(image => {
          return [image.Id, image]
        }),
      ),
      buildCache,
    }
  })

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

async function buildImage(context: NodeJS.ReadableStream, options: ImageBuildOptions): Promise<ImageBuild> {
  await logDockerBaselineInventory()
  try {
    const stream = await docker.buildImage(context, {
      ...options,
      rm: true,
      forcerm: true,
    })

    await new Promise<void>((resolve, reject) => {
      // Docker reports failed build steps as progress events, not stream errors
      let buildError: string | undefined

      docker.modem.followProgress(
        stream,
        error => {
          if (error) {
            reject(error)
          } else if (buildError !== undefined) {
            reject(new Error(`Failed to build image ${options.t}: ${buildError}`))
          } else {
            resolve()
          }
        },
        (event: BuildProgressEvent) => {
          const errorMessage = event.errorDetail?.message ?? event.error
          if (errorMessage !== undefined && buildError === undefined) {
            buildError = errorMessage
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

    return {
      tagName: options.t,
    }
  } finally {
    await logDockerDiskUsage(`build ${options.t}`)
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

/**
 * Returns the local image tagged `tagName`, or `null` when it does not exist.
 */
async function findImage(tagName: string): Promise<ImageBuild | null> {
  try {
    await docker.getImage(tagName).inspect()
    return {
      tagName,
    }
  } catch (error) {
    if (isDockerNotFoundError(error)) {
      return null
    }
    throw error
  }
}

/**
 * Returns the ID of the local image tagged `tagName`, or `null` when it does
 * not exist.
 */
async function getImageId(tagName: string): Promise<string | null> {
  try {
    const info = await docker.getImage(tagName).inspect()
    return info.Id
  } catch (error) {
    if (isDockerNotFoundError(error)) {
      return null
    }
    throw error
  }
}

/**
 * Pulls `tagName` and returns the ID of the pulled image.
 */
async function pullImage(tagName: string): Promise<string> {
  const stream = await docker.pull(tagName)
  await new Promise<void>((resolve, reject) => {
    // Docker reports failed pulls as progress events, not stream errors
    let pullError: string | undefined

    docker.modem.followProgress(
      stream,
      error => {
        if (error) {
          reject(error)
        } else if (pullError !== undefined) {
          reject(new Error(`Failed to pull image ${tagName}: ${pullError}`))
        } else {
          resolve()
        }
      },
      (event: BuildProgressEvent) => {
        pullError ??= event.errorDetail?.message ?? event.error
      },
    )
  })

  const id = await getImageId(tagName)
  if (id === null) {
    throw new Error(`Pulled image ${tagName} is not available locally`)
  }
  return id
}

/**
 * Writes `image` to `outputPath` as a tarball that `docker load` accepts.
 */
async function saveImage(image: ImageBuild, outputPath: string): Promise<void> {
  const stream = await docker.getImage(image.tagName).get()
  await pipeline(stream, createWriteStream(outputPath))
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
let peakActiveContainers = 0

function trackContainer(container: RunningContainer) {
  if (activeContainers.size === 0) {
    process.once('SIGINT', terminationHandlers.SIGINT)
    process.once('SIGTERM', terminationHandlers.SIGTERM)
  }

  activeContainers.add(container)
  peakActiveContainers = Math.max(peakActiveContainers, activeContainers.size)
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
    const removal = ImageRemovalSchema.parse(await docker.getImage(image.tagName).remove())
    debug(
      {
        image: image.tagName,
        ...removal,
      },
      'Removed Docker image',
    )
  } catch (error) {
    if (!isDockerNotFoundError(error)) {
      throw error
    }
    debug({image: image.tagName}, 'Docker image was already removed')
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
  await logDockerInventory(`prune run ${run}`)
}

async function logDockerDiskUsage(operation: string): Promise<void> {
  try {
    const usage = DockerDiskUsageSchema.parse(await docker.df())
    debug(
      {
        operation,
        ...usage,
        ...(await getDockerFilesystemUsage()),
      },
      'Docker disk usage',
    )
  } catch (err) {
    warn({err, operation}, 'Failed to read Docker disk usage')
  }
}

type DockerFilesystemUsage = {
  freeBytes?: number
  totalBytes?: number
}

let dockerRootDir: string | undefined

async function getDockerFilesystemUsage(): Promise<DockerFilesystemUsage> {
  try {
    dockerRootDir ??= DockerInfoSchema.parse(await docker.info()).DockerRootDir
    // The Docker data root may only exist inside a VM, such as Docker Desktop
    const stats = await statfs(dockerRootDir).catch(() => {
      return statfs('/')
    })
    const blockSize = stats.frsize || stats.bsize
    return {
      freeBytes: stats.bavail * blockSize,
      totalBytes: stats.blocks * blockSize,
    }
  } catch (err) {
    warn({err}, 'Failed to read Docker filesystem usage')
    return {}
  }
}

const ContainerSizeSchema = z.array(
  z
    .object({
      SizeRw: z.number().optional(),
    })
    .passthrough(),
)

/**
 * Returns the bytes a container has written to its writable layer, or
 * `undefined` when Docker does not report a size.
 */
async function getContainerWritableLayerBytes(container: RunningContainer): Promise<number | undefined> {
  const containers = ContainerSizeSchema.parse(
    await docker.listContainers({
      all: true,
      size: true,
      filters: {
        id: [container.id],
      },
    }),
  )
  return containers[0]?.SizeRw
}

const HOST_RESOURCE_SAMPLE_INTERVAL_MS = 10_000

type HostResourceUsage = {
  samples: number
  minAvailableMemoryBytes?: number
  totalMemoryBytes: number
  minFreeDiskBytes?: number
  totalDiskBytes?: number
  peakActiveContainers: number
}

/**
 * Samples host memory and Docker disk space until disposed, then logs the
 * lowest values observed and the peak number of active containers.
 *
 * Memory is read from the host running agent-eval. With Docker Desktop,
 * containers run in a VM whose memory is not included.
 */
function monitorHostResources(intervalMs: number = HOST_RESOURCE_SAMPLE_INTERVAL_MS): AsyncDisposable {
  const usage: HostResourceUsage = {
    samples: 0,
    totalMemoryBytes: os.totalmem(),
    peakActiveContainers: 0,
  }
  peakActiveContainers = activeContainers.size
  let pending: Promise<void> | undefined

  async function sample(): Promise<void> {
    const {freeBytes, totalBytes} = await getDockerFilesystemUsage()
    const availableMemoryBytes = os.freemem()
    usage.samples += 1
    usage.minAvailableMemoryBytes = Math.min(usage.minAvailableMemoryBytes ?? Infinity, availableMemoryBytes)
    if (freeBytes !== undefined) {
      usage.minFreeDiskBytes = Math.min(usage.minFreeDiskBytes ?? Infinity, freeBytes)
      usage.totalDiskBytes = totalBytes
    }
    debug(
      {
        availableMemoryBytes,
        freeDiskBytes: freeBytes,
        activeContainers: activeContainers.size,
      },
      'Host resource sample',
    )
  }

  function scheduleSample() {
    pending ??= sample().finally(() => {
      pending = undefined
    })
  }

  scheduleSample()
  const interval = setInterval(scheduleSample, intervalMs)
  interval.unref()

  return {
    async [Symbol.asyncDispose]() {
      clearInterval(interval)
      await pending
      await sample()
      usage.peakActiveContainers = peakActiveContainers
      info(usage, 'Host resource usage')
    },
  }
}

let baselineInventory: Promise<void> | undefined

function logDockerBaselineInventory(): Promise<void> {
  baselineInventory ??= logDockerInventory('baseline')
  return baselineInventory
}

const LARGEST_IMAGES_LIMIT = 15

async function logDockerInventory(operation: string): Promise<void> {
  try {
    const [images, containers, usage] = await Promise.all([
      docker.listImages({all: true}),
      docker.listContainers({all: true}),
      docker.df(),
    ])
    const imageSummaries = z.array(ImageSummarySchema).parse(images)
    const containerSummaries = z.array(ContainerSummarySchema).parse(containers)
    const {imageSizes, buildCache} = DockerInventoryUsageSchema.parse(usage)

    const imagesByRun: Record<string, number> = {}
    for (const image of imageSummaries) {
      const run = image.Labels[RUN_IMAGE_LABEL] ?? 'none'
      imagesByRun[run] = (imagesByRun[run] ?? 0) + 1
    }

    const largestImages = imageSummaries
      .map(image => {
        // `docker system df` calculates shared sizes that the image list omits
        const sizes = imageSizes.get(image.Id) ?? image
        return {
          id: image.Id.replace(/^sha256:/, '').slice(0, 12),
          tags: image.RepoTags,
          run: image.Labels[RUN_IMAGE_LABEL],
          created: image.Created,
          size: sizes.Size,
          uniqueSize: sizes.SharedSize >= 0 ? sizes.Size - sizes.SharedSize : undefined,
          containers: sizes.Containers,
        }
      })
      .toSorted((a, b) => {
        return (b.uniqueSize ?? b.size) - (a.uniqueSize ?? a.size)
      })
      .slice(0, LARGEST_IMAGES_LIMIT)

    debug(
      {
        operation,
        images: imageSummaries.length,
        untaggedImages: imageSummaries.filter(image => {
          return image.RepoTags.length === 0
        }).length,
        imagesByRun,
        largestImages,
        containers: containerSummaries,
        ...buildCache,
        ...(await getDockerFilesystemUsage()),
      },
      'Docker inventory',
    )
  } catch (err) {
    warn({err, operation}, 'Failed to read Docker inventory')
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
  resources?: ContainerResources
}

const RUNNING_CONTAINER: unique symbol = Symbol('RUNNING_CONTAINER')

type RunningContainer = Docker.Container & {
  readonly [RUNNING_CONTAINER]: true
}

const DockerResourceSupportSchema = z
  .object({
    NCPU: z.number(),
    MemoryLimit: z.boolean().optional(),
    SwapLimit: z.boolean().optional(),
    CpuCfsQuota: z.boolean().optional(),
  })
  .passthrough()

/**
 * Checks once that the Docker daemon can apply the container resource limits,
 * so that an unsupported limit fails the run before any image builds instead of
 * failing, or being dropped, for every trial.
 */
async function checkContainerResources({memoryBytes, cpus}: ContainerResources): Promise<void> {
  if (memoryBytes === undefined && cpus === undefined) {
    return
  }

  const support = DockerResourceSupportSchema.parse(await docker.info())
  if (memoryBytes !== undefined && support.MemoryLimit === undefined) {
    throw new Error('Cannot verify Docker memory limit support on this host')
  }
  // Without memory limit support, Docker drops the limit with only a warning
  if (memoryBytes !== undefined && !support.MemoryLimit) {
    throw new Error('Cannot limit container memory because Docker does not support memory limits on this host')
  }
  if (memoryBytes !== undefined && support.SwapLimit === undefined) {
    throw new Error('Cannot verify Docker swap limit support on this host')
  }
  if (memoryBytes !== undefined && !support.SwapLimit) {
    throw new Error('Cannot disable container swap because Docker does not support swap limits on this host')
  }
  if (cpus !== undefined && support.CpuCfsQuota === undefined) {
    throw new Error('Cannot verify Docker CPU quota support on this host')
  }
  if (cpus !== undefined && !support.CpuCfsQuota) {
    throw new Error('Cannot limit container CPUs because Docker does not support CPU quotas on this host')
  }
  if (cpus !== undefined && cpus > support.NCPU) {
    throw new Error(`Cannot limit containers to ${cpus} CPUs because Docker has ${support.NCPU} CPUs available`)
  }
}

function getResourceHostConfig({memoryBytes, cpus}: ContainerResources): Docker.HostConfig {
  return {
    // Matching the swap limit to the memory limit disables swap, so a process
    // that exceeds the limit is killed instead of swapping
    ...(memoryBytes === undefined
      ? {}
      : {
          Memory: memoryBytes,
          MemorySwap: memoryBytes,
        }),
    ...(cpus === undefined
      ? {}
      : {
          NanoCpus: Math.round(cpus * 1e9),
        }),
  }
}

async function createContainer({image, resources = {}, ...rest}: CreateContainerOptions): Promise<RunningContainer> {
  const container = await docker.createContainer({
    Image: image.tagName,
    Cmd: ['sleep', 'infinity'],
    Tty: true,
    ...rest,
    HostConfig: {
      AutoRemove: true,
      ...getResourceHostConfig(resources),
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
  checkContainerResources,
  createContainer,
  removeContainer,
  buildImage,
  buildImageFromDockerfile,
  removeImage,
  getRunImageLabels,
  pruneRunImages,
  exec,
  findImage,
  getImageId,
  getImageLabels,
  getImageTag,
  getImageReference,
  isDockerOutOfSpaceError,
  logDockerInventory,
  pullImage,
  saveImage,
  getContainerWritableLayerBytes,
  monitorHostResources,
}
export type {ImageBuild, RunningContainer}
