import Queue from 'p-queue'
import type {CopilotRunner} from './copilot-runner'
import type {ImageBuild} from './docker'
import {DefaultHost, type Host} from './host'
import {debug, error as logError, info, warn} from './logger'
import type {Trial} from './trial/trial'
import type {RunTrialResult} from './trial/run'
import {runTrial} from './trial/run'
import {buildScenarioImage, removeScenarioImage, type Scenario} from './scenario/scenario'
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
}

/**
 * Creates a plan from a collection of trials. We use this to build a plan so
 * th at the trials are randomized before running.
 */
function createPlan<T extends Trial>({trials}: CreatePlanOptions<T>): Plan<T> {
  return {
    trials: randomize(trials),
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
  copilotToken: string
  host?: Host
  plan: Plan<T>
}

type RunPlanResult<T extends Trial> = {
  results: Array<{trial: T; result: RunTrialResult}>
}

async function runPlan<T extends Trial>({
  artifactsDirectory,
  copilotConcurrency,
  containerConcurrency,
  copilotToken,
  host = DefaultHost,
  plan,
}: RunPlanOptions<T>): Promise<RunPlanResult<T>> {
  debug(
    'Running plan with %s trials: %o',
    plan.trials.length,
    plan.trials.map(trial => trial.id),
  )

  const copilotQueue = new Queue({
    concurrency: copilotConcurrency,
  })
  const containerQueue = new Queue({
    concurrency: containerConcurrency,
  })
  const scenarioImages = createScenarioImageTracker(plan.trials)

  const results = await Promise.all(
    plan.trials.map(async trial => {
      try {
        return await retry(() => {
          return containerQueue.add(async () => {
            const dockerImage = await buildScenarioImage({
              host,
              scenario: trial.scenario,
            })
            scenarioImages.set(trial.scenario, dockerImage)
            await using sandbox = await host.createSandbox({
              dockerImage,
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
        await scenarioImages.release(trial.scenario)
      }
    }),
  )

  return {
    results,
  }
}

/**
 * Tracks the trials left for each scenario so that its images are removed
 * once its last trial settles. Each scenario image, and the sandbox image built
 * from it, is unique to a scenario and is not shared across scenarios.
 */
function createScenarioImageTracker(trials: ReadonlyArray<Pick<Trial, 'scenario'>>) {
  const remaining = new Map<string, number>()
  const images = new Map<string, ImageBuild>()

  for (const trial of trials) {
    remaining.set(trial.scenario.id, (remaining.get(trial.scenario.id) ?? 0) + 1)
  }

  return {
    set(scenario: Scenario, image: ImageBuild) {
      images.set(scenario.id, image)
    },
    async release(scenario: Scenario) {
      const count = (remaining.get(scenario.id) ?? 1) - 1
      remaining.set(scenario.id, count)
      if (count > 0) {
        return
      }

      const image = images.get(scenario.id)
      if (!image) {
        return
      }

      images.delete(scenario.id)
      info('Removing image: %s', image.tagName)

      try {
        await removeScenarioImage(image)
      } catch (error) {
        warn({err: error}, 'Failed to remove image: %s', image.tagName)
      }
    },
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
    if (retries > 0) {
      logError({err: error}, 'Retrying')
      return retry(fn, retries - 1)
    }
    throw error
  }
}

export {createPlan, createPlanFromManifest, selectPlanTrials, runPlan}
export type {Plan, RunPlanResult}
