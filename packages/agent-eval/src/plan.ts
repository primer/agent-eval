import {randomBytes} from 'node:crypto'
import Queue from 'p-queue'
import type {CopilotRunner} from './copilot-runner'
import type {SandboxImage} from './sandbox/images/sandbox'
import {DefaultHost, type Host} from './host'
import {debug, error as logError, info, warn} from './logger'
import type {Trial} from './trial/trial'
import type {RunTrialResult} from './trial/run'
import {runTrial} from './trial/run'
import {buildScenarioImage, removeScenarioImage, type Scenario} from './scenario/scenario'
import {selectShard, type Shard} from './shard'
import {CopilotLocalSandbox, type SandboxBackend} from './sandbox/copilot-local'
import {CopilotSandboxPolicyError} from './sandbox/copilot-sandbox-error'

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
  attemptConcurrency?: number
  sandbox?: SandboxBackend
  sandboxRoot?: string
  plan: Plan<T>
}

type RunPlanResult<T extends Trial> = {
  results: Array<{trial: T; result: RunTrialResult}>
  sandbox?: SandboxBackend
}

async function runPlan<T extends Trial>({
  artifactsDirectory,
  copilotConcurrency,
  containerConcurrency,
  copilotToken,
  host = DefaultHost,
  attemptConcurrency,
  sandbox: sandboxBackend = 'docker',
  sandboxRoot,
  plan,
}: RunPlanOptions<T>): Promise<RunPlanResult<T>> {
  if (sandboxBackend === 'copilot-local' && plan.trials.length > 0) {
    validateCopilotLocalPlan(plan.trials)
    if (!sandboxRoot) {
      throw new Error(
        'The copilot-local sandbox requires AGENT_EVAL_COPILOT_SANDBOX_ROOT to point to a prepared Linux root filesystem',
      )
    }
    await CopilotLocalSandbox.validateEnvironment(sandboxRoot)
  }

  debug(
    'Running plan with %s trials: %o',
    plan.trials.length,
    plan.trials.map(trial => trial.id),
  )

  const copilotQueue = new Queue({
    concurrency: copilotConcurrency,
  })
  const containerQueue = new Queue({
    concurrency:
      sandboxBackend === 'copilot-local' ? (attemptConcurrency ?? containerConcurrency) : containerConcurrency,
  })
  // Image tags are owned by this run so that other runs on the same Docker
  // daemon keep their images when this run removes its own
  const run = randomBytes(4).toString('hex')
  const scenarioImages = createScenarioImageTracker(plan.trials)

  let localSandboxFailure: CopilotSandboxPolicyError | undefined
  const trialRuns = plan.trials.map(async trial => {
    try {
      return await retry(
        () => {
          return containerQueue.add(async () => {
            if (localSandboxFailure) {
              throw localSandboxFailure
            }
            const trialSandbox =
              sandboxBackend === 'copilot-local'
                ? await CopilotLocalSandbox.create({
                    rootfs: sandboxRoot!,
                    scenario: trial.scenario,
                  })
                : await createDockerSandbox({
                    host,
                    scenario: trial.scenario,
                    run,
                    scenarioImages,
                  })
            await using sandbox = trialSandbox
            try {
              const result = await runTrial({
                artifactsDirectory,
                copilotQueue,
                copilotToken,
                captureWalkthrough: sandboxBackend !== 'copilot-local',
                host,
                sandbox,
                sandboxed: sandboxBackend === 'copilot-local',
                trial,
              })
              return {
                trial,
                result,
              }
            } catch (error) {
              if (sandboxBackend === 'copilot-local' && error instanceof CopilotSandboxPolicyError) {
                localSandboxFailure ??= error
              }
              throw error
            }
          })
        },
        3,
        (error: unknown) => {
          return (
            sandboxBackend !== 'copilot-local' ||
            (!(error instanceof CopilotSandboxPolicyError) && localSandboxFailure === undefined)
          )
        },
      )
    } finally {
      await scenarioImages.release(trial.scenario)
    }
  })

  const results =
    sandboxBackend === 'copilot-local'
      ? await Promise.allSettled(trialRuns).then(settled => {
          if (localSandboxFailure) {
            throw localSandboxFailure
          }
          return settled.map(result => {
            if (result.status === 'rejected') {
              throw result.reason
            }
            return result.value
          })
        })
      : await Promise.all(trialRuns)

  return {
    results,
    sandbox: sandboxBackend,
  }
}

async function createDockerSandbox({
  host,
  scenario,
  run,
  scenarioImages,
}: {
  host: Host
  scenario: Scenario
  run: string
  scenarioImages: ReturnType<typeof createScenarioImageTracker>
}) {
  const dockerImage = await buildScenarioImage({
    host,
    scenario,
    run,
  })
  scenarioImages.set(scenario, dockerImage)
  return await host.createSandbox({
    dockerImage,
  })
}

function validateCopilotLocalPlan(trials: ReadonlyArray<Trial>): void {
  const unsupported: Array<string> = []
  for (const trial of trials) {
    if (trial.runner !== 'copilot-sdk') {
      unsupported.push(`trial "${trial.id}" must use runner "copilot-sdk"`)
    }
    if (trial.scenario.image.type !== 'Default') {
      unsupported.push(`trial "${trial.id}" must use the default scenario image`)
    }
    if (trial.scenario.setup || trial.setup || trial.treatment.setup) {
      unsupported.push(`trial "${trial.id}" cannot define setup hooks`)
    }
    if (trial.scenario.checks.length > 0) {
      unsupported.push(`trial "${trial.id}" cannot define checks`)
    }
    if (trial.scenario.judges.length > 0) {
      unsupported.push(`trial "${trial.id}" cannot define judges`)
    }
  }
  if (unsupported.length > 0) {
    throw new Error(`The copilot-local sandbox does not support this plan:\n- ${unsupported.join('\n- ')}`)
  }
}

/**
 * Tracks the trials left for each scenario so that its images are removed
 * once its last trial settles. Scenarios from different directories can share
 * an ID, so every image built for an ID is removed with it.
 */
function createScenarioImageTracker(trials: ReadonlyArray<Pick<Trial, 'scenario'>>) {
  const remaining = new Map<string, number>()
  const images = new Map<string, Map<string, SandboxImage>>()

  for (const trial of trials) {
    remaining.set(trial.scenario.id, (remaining.get(trial.scenario.id) ?? 0) + 1)
  }

  return {
    set(scenario: Scenario, image: SandboxImage) {
      let scenarioImages = images.get(scenario.id)
      if (!scenarioImages) {
        scenarioImages = new Map()
        images.set(scenario.id, scenarioImages)
      }
      scenarioImages.set(image.tagName, image)
    },
    async release(scenario: Scenario) {
      const count = (remaining.get(scenario.id) ?? 1) - 1
      remaining.set(scenario.id, count)
      if (count > 0) {
        return
      }

      const scenarioImages = images.get(scenario.id)
      if (!scenarioImages) {
        return
      }

      images.delete(scenario.id)

      for (const image of scenarioImages.values()) {
        info('Removing image: %s', image.tagName)

        try {
          await removeScenarioImage(image)
        } catch (error) {
          warn({err: error}, 'Failed to remove image: %s', image.tagName)
        }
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

async function retry<T>(
  fn: () => Promise<T>,
  retries: number = 3,
  shouldRetry: (error: unknown) => boolean = () => true,
): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (retries > 0 && shouldRetry(error)) {
      logError({err: error}, 'Retrying')
      return retry(fn, retries - 1, shouldRetry)
    }
    throw error
  }
}

export {createPlan, createPlanFromManifest, selectPlanTrials, runPlan}
export type {Plan, RunPlanResult}
