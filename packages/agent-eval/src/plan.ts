import {randomBytes, randomUUID} from 'node:crypto'
import Queue from 'p-queue'
import type {CopilotRunner} from './copilot-runner'
import type {SandboxImage} from './sandbox/images/sandbox'
import type {ContainerResources} from './sandbox/types'
import {DefaultHost, type Host} from './host'
import {debug, error as logError, getLogger, info, warn, withLogger} from './logger'
import type {Trial} from './trial/trial'
import type {RunTrialResult} from './trial/run'
import {runTrial} from './trial/run'
import {buildScenarioImage, removeScenarioImage, type Scenario} from './scenario/scenario'
import {
  checkContainerResources,
  isDockerOutOfSpaceError,
  logDockerInventory,
  monitorHostResources,
  pruneRunImages,
} from './docker'
import {selectShard, type Shard} from './shard'

/**
 * A Plan represents an ordered collection of trials to run. Plans are created
 * through `createPlan` which ensures randomized order or through `createPlanFromManifest`
 * which assumes the trials have already been randomized.
 */
type Plan<T extends Trial = Trial> = {
  trials: Array<T>
}

type CreatePlanOptions<T extends Trial> = {
  trials: Array<T>
  attempts?: number
}

/**
 * Creates a plan from a collection of trials. We use this to build a plan so
 * th at the trials are randomized before running.
 */
function createPlan<T extends Trial>({trials, attempts = 1}: CreatePlanOptions<T>): Plan<T> {
  const expanded =
    attempts === 1
      ? trials
      : trials.flatMap(trial => {
          return Array.from({length: attempts}, (_, offset) => {
            return {
              ...trial,
              id: offset === 0 ? trial.id : randomUUID(),
              attempt: {groupId: trial.id, index: offset + 1, total: attempts},
            }
          })
        })
  return {
    trials: randomize(expanded),
  }
}

type CreatePlanFromManifestOptions<T extends Trial> = {
  trials: Array<T>
}

/**
 * Creates a plan from a collection of trials that have come from a manifest.
 * It is assumed that these have already been randomized when saved to the
 * manifest.
 */
function createPlanFromManifest<T extends Trial>({trials}: CreatePlanFromManifestOptions<T>): Plan<T> {
  return {
    trials,
  }
}

type SelectPlanTrialsOptions<T> = {
  trials: Array<T>
  runner?: CopilotRunner
  shard?: Shard
}

function selectPlanTrials<T extends Pick<Trial, 'runner'>>({
  trials,
  runner,
  shard,
}: SelectPlanTrialsOptions<T>): Array<T> {
  if (
    runner &&
    !trials.some(trial => {
      return trial.runner === runner
    })
  ) {
    throw new Error(
      `No trials found for runner "${runner}" in the saved plan. Add "${runner}" to the configuration's runners and create a new plan.`,
    )
  }

  const selected = shard ? selectShard(trials, shard) : trials
  return runner
    ? selected.filter(trial => {
        return trial.runner === runner
      })
    : selected
}

type RunPlanOptions<T extends Trial> = {
  artifactsDirectory: string
  copilotConcurrency: number
  containerConcurrency: number
  containerResources?: ContainerResources
  copilotToken: string
  host?: Host
  plan: Plan<T>
  scenarioImageCacheSize?: number
}

type RunPlanResult<T extends Trial> = {
  results: Array<{trial: T; result: RunTrialResult}>
}

async function runPlan<T extends Trial>({
  artifactsDirectory,
  copilotConcurrency,
  containerConcurrency,
  containerResources,
  copilotToken,
  host = DefaultHost,
  plan,
  scenarioImageCacheSize,
}: RunPlanOptions<T>): Promise<RunPlanResult<T>> {
  debug(
    'Running plan with %s trials: %o',
    plan.trials.length,
    plan.trials.map(trial => trial.id),
  )

  await checkContainerResources(containerResources ?? {})
  await using _hostResources = monitorHostResources()

  const copilotQueue = new Queue({
    concurrency: copilotConcurrency,
  })
  const containerQueue = new Queue({
    concurrency: containerConcurrency,
  })
  // Image tags are owned by this run so that other runs on the same Docker
  // daemon keep their images when this run removes its own
  const run = randomBytes(4).toString('hex')
  const scenarioImages = createScenarioImageCache({
    // By default, keep one idle image slot beyond active trial containers.
    capacity: scenarioImageCacheSize ?? Math.max(1, containerConcurrency + 1),
    host,
    run,
  })

  // Trials reserve cache entries in plan order, so cache capacity bounds how
  // far image builds run ahead of trials without pulling later trials forward.
  let previousReservation: Promise<void> = Promise.resolve()

  // Wait for all trials before cleaning images, since some may still be using them after one fails.
  const outcomes = await Promise.allSettled(
    plan.trials.map(async trial => {
      const turn = previousReservation
      const reservation = Promise.withResolvers<void>()
      previousReservation = reservation.promise

      return await retry(async () => {
        // Acquire the image before taking a container slot so that builds do
        // not hold slots. Slot holders already have their image, so waiting
        // for a slot while holding an image cannot block them.
        let dockerImage: SandboxImage
        try {
          await turn
          dockerImage = await scenarioImages.acquire(trial.scenario, reservation.resolve)
        } finally {
          reservation.resolve()
        }

        try {
          return await containerQueue.add(async () => {
            // Tag sandbox logs, such as its resource usage, with the trial
            const context = {
              logger: getLogger().logger.child({
                trialId: trial.id,
              }),
            }
            return await withLogger(context, async () => {
              await using sandbox = await host.createSandbox({
                dockerImage,
                resources: containerResources,
              })
              const result = await runTrial({
                artifactsDirectory,
                copilotQueue,
                copilotToken,
                host,
                sandbox,
                trial,
              })
              return {
                trial,
                result,
              }
            })
          })
        } finally {
          await scenarioImages.release(trial.scenario, dockerImage)
        }
      })
    }),
  )

  await scenarioImages.cleanup()

  try {
    await pruneRunImages(run)
  } catch (err) {
    warn({err, run}, 'Failed to prune dangling images for run')
  }

  const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => {
    return outcome.status === 'rejected'
  })
  if (failed) {
    throw failed.reason
  }

  return {
    results: outcomes.map(outcome => {
      if (outcome.status === 'rejected') {
        throw outcome.reason
      }
      return outcome.value
    }),
  }
}

type ScenarioImageCacheEntry = {
  image?: SandboxImage
  pending: Promise<SandboxImage>
  active: number
  lastUsed: number
  evicting: boolean
  invalidated: boolean
}

type ScenarioImageCacheOptions = {
  capacity: number
  host: Host
  run: string
}

class ScenarioImageBuildRecoveredError extends Error {
  constructor(cause: unknown) {
    super('Scenario image build failed after reclaiming Docker disk space', {cause})
    this.name = 'ScenarioImageBuildRecoveredError'
  }
}

class ScenarioImageBuildRecoveryError extends Error {
  constructor(message: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`${message}: ${detail}`, {cause})
    this.name = 'ScenarioImageBuildRecoveryError'
  }
}

function createScenarioImageCache({capacity, host, run}: ScenarioImageCacheOptions) {
  const entries = new Map<string, ScenarioImageCacheEntry>()
  const capacityWaiters = new Set<() => void>()
  let useCounter = 0
  let diskPressureRecovery: Promise<void> | undefined

  function getKey(scenario: Scenario): string {
    return JSON.stringify([scenario.id, scenario.directory])
  }

  function notifyCapacityWaiters() {
    for (const resolve of capacityWaiters) {
      resolve()
    }
    capacityWaiters.clear()
  }

  function waitForCapacity(): Promise<void> {
    return new Promise(resolve => {
      capacityWaiters.add(resolve)
    })
  }

  async function evict(entry: ScenarioImageCacheEntry): Promise<void> {
    const image = entry.image
    if (image === undefined) {
      return
    }

    const aliases = Array.from(entries.entries()).filter(([, alias]) => {
      return alias.image?.tagName === image.tagName
    })
    for (const [, alias] of aliases) {
      alias.evicting = true
      alias.invalidated = true
    }
    info('Evicting scenario image: %s', image.tagName)
    try {
      await removeScenarioImage(image)
      for (const [aliasKey] of aliases) {
        entries.delete(aliasKey)
      }
    } finally {
      for (const [, alias] of aliases) {
        alias.evicting = false
      }
      notifyCapacityWaiters()
    }
  }

  async function recoverFromDiskPressure(): Promise<void> {
    if (diskPressureRecovery) {
      return await diskPressureRecovery
    }

    info('Reclaiming run-owned Docker images after an out-of-space error')
    const recovery = (async () => {
      await logDockerInventory('out of space')
      while (true) {
        const currentEntries = Array.from(entries.entries())
        const pendingBuild = currentEntries.some(([, entry]) => entry.image === undefined)
        if (pendingBuild) {
          await waitForCapacity()
          continue
        }

        const candidate = currentEntries.find(([, entry]) => {
          return (
            entry.image !== undefined &&
            currentEntries.every(([, alias]) => {
              return alias.image?.tagName !== entry.image?.tagName || (alias.active === 0 && !alias.evicting)
            })
          )
        })
        if (candidate) {
          await evict(candidate[1])
          continue
        }

        if (currentEntries.length === 0) {
          break
        }
        await waitForCapacity()
      }

      await pruneRunImages(run)
    })()
    const guardedRecovery = recovery.catch(error => {
      throw new ScenarioImageBuildRecoveryError('Failed to reclaim Docker disk space', error)
    })
    diskPressureRecovery = guardedRecovery
    try {
      await guardedRecovery
    } finally {
      diskPressureRecovery = undefined
      notifyCapacityWaiters()
    }
  }

  // Returns the pending build without awaiting it, so a trial that starts a
  // build resumes before later trials that share it.
  function build(
    scenario: Scenario,
    key: string,
    allowDiskPressureRecovery: boolean,
    onReserve: () => void,
  ): Promise<SandboxImage> {
    const pending = Promise.resolve()
      .then(() => {
        return buildScenarioImage({
          host,
          scenario,
          run,
        })
      })
      .then(image => {
        const entry = entries.get(key)
        if (entry?.pending === pending) {
          entry.image = image
        }
        return image
      })
      .catch(async error => {
        if (entries.get(key)?.pending === pending) {
          entries.delete(key)
        }

        if (!isDockerOutOfSpaceError(error)) {
          throw error
        }

        if (!allowDiskPressureRecovery) {
          throw new ScenarioImageBuildRecoveryError(
            'Scenario image build still failed after reclaiming Docker disk space',
            error,
          )
        }

        const recovery = recoverFromDiskPressure()
        notifyCapacityWaiters()
        try {
          await recovery
        } catch (recoveryError) {
          throw new ScenarioImageBuildRecoveryError(
            'Failed to recover Docker disk space after an image build failed',
            new AggregateError(
              [error, recoveryError],
              `Image build failed (${error instanceof Error ? error.message : String(error)}); ` +
                `disk-space recovery failed (${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)})`,
              {cause: recoveryError},
            ),
          )
        }

        throw new ScenarioImageBuildRecoveredError(error)
      })
      .finally(() => {
        notifyCapacityWaiters()
      })
    const entry: ScenarioImageCacheEntry = {
      pending,
      active: 1,
      lastUsed: ++useCounter,
      evicting: false,
      invalidated: false,
    }
    entries.set(key, entry)
    onReserve()

    return pending
  }

  /**
   * Resolves with the scenario image once it is ready. `onReserve` runs when
   * the caller holds a cache entry, before a pending build finishes.
   */
  async function acquire(scenario: Scenario, onReserve: () => void = () => {}): Promise<SandboxImage> {
    const key = getKey(scenario)
    let recoveredFromDiskPressure = false

    async function recoverAfterBuildFailure(error: unknown): Promise<boolean> {
      if (!(error instanceof ScenarioImageBuildRecoveredError)) {
        return false
      }

      if (recoveredFromDiskPressure) {
        throw new ScenarioImageBuildRecoveryError(
          'Scenario image build failed after reclaiming Docker disk space',
          error,
        )
      }

      recoveredFromDiskPressure = true
      info('Retrying scenario image build after reclaiming run-owned Docker images')
      return true
    }

    while (true) {
      if (diskPressureRecovery) {
        await diskPressureRecovery
        continue
      }

      const cached = entries.get(key)
      if (cached) {
        if (cached.evicting) {
          await waitForCapacity()
          continue
        }

        if (cached.invalidated) {
          await evict(cached)
          continue
        }

        cached.active += 1
        cached.lastUsed = ++useCounter
        onReserve()
        try {
          return await cached.pending
        } catch (error) {
          cached.active -= 1
          notifyCapacityWaiters()

          if (await recoverAfterBuildFailure(error)) {
            continue
          }

          throw error
        }
      }

      const currentEntries = Array.from(entries.entries())
      const invalidated = currentEntries.find(([, entry]) => {
        return entry.invalidated && !entry.evicting
      })
      if (invalidated) {
        await evict(invalidated[1])
        continue
      }

      if (entries.size < capacity && !currentEntries.some(([, entry]) => entry.evicting)) {
        try {
          return await build(scenario, key, !recoveredFromDiskPressure, onReserve)
        } catch (error) {
          if (await recoverAfterBuildFailure(error)) {
            continue
          }

          throw error
        }
      }

      // Pending builds may resolve to an existing tag, so wait before removing any aliases.
      const pendingBuild = currentEntries.some(([, entry]) => entry.image === undefined)
      const candidate = currentEntries
        .filter(([, entry]) => {
          return (
            !pendingBuild &&
            entry.image !== undefined &&
            currentEntries.every(([, alias]) => {
              return alias.image?.tagName !== entry.image?.tagName || (alias.active === 0 && !alias.evicting)
            })
          )
        })
        .sort(([, first], [, second]) => {
          const lastUsed = (entry: ScenarioImageCacheEntry) => {
            return Math.max(
              ...currentEntries
                .filter(([, alias]) => alias.image?.tagName === entry.image?.tagName)
                .map(([, alias]) => alias.lastUsed),
            )
          }
          return lastUsed(first) - lastUsed(second)
        })[0]

      if (candidate) {
        await evict(candidate[1])
      } else {
        await waitForCapacity()
      }
    }
  }

  async function release(scenario: Scenario, image: SandboxImage): Promise<void> {
    const entry = entries.get(getKey(scenario))
    if (!entry || entry.image?.tagName !== image.tagName) {
      throw new Error(`Scenario image is not in the cache: ${image.tagName}`)
    }

    entry.active -= 1
    entry.lastUsed = ++useCounter
    notifyCapacityWaiters()
  }

  async function cleanup(): Promise<void> {
    const cachedEntries = Array.from(entries.values())
    entries.clear()
    const images = new Map(
      cachedEntries.flatMap(entry => (entry.image === undefined ? [] : [[entry.image.tagName, entry.image] as const])),
    )

    await Promise.all(
      Array.from(images.values()).map(image => {
        return removeScenarioImage(image).catch(err => {
          warn({err}, 'Failed to remove scenario image: %s', image.tagName)
        })
      }),
    )
  }

  return {
    acquire,
    cleanup,
    release,
  }
}

function randomize<T>(input: Array<T>): Array<T> {
  const randomized: Array<T> = input.slice()

  // Fisher-Yates shuffle
  for (let i = randomized.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[randomized[i], randomized[j]] = [randomized[j], randomized[i]]
  }

  return randomized
}

async function retry<T>(fn: () => Promise<T>, retries: number = 3): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ScenarioImageBuildRecoveryError) {
      throw error
    }

    if (retries > 0) {
      logError({err: error}, 'Retrying')
      return retry(fn, retries - 1)
    }
    throw error
  }
}

export {createPlan, createPlanFromManifest, selectPlanTrials, runPlan}
export type {Plan, RunPlanResult}
