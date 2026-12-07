import {afterEach, expect, test, vi} from 'vitest'
import type {CopilotRunner} from './copilot-runner'
import {VirtualHost} from './host'
import {runPlan, selectPlanTrials} from './plan'
import {buildScenarioImage, removeScenarioImage, type Scenario} from './scenario/scenario'
import {runTrial} from './trial/run'
import type {Trial} from './trial/trial'

vi.mock('./scenario/scenario', () => {
  return {
    buildScenarioImage: vi.fn(async ({scenario}: {scenario: Scenario}) => {
      return {
        tagName: `agent-eval/scenarios/${scenario.id}:${scenario.directory}`,
      }
    }),
    removeScenarioImage: vi.fn(async () => {}),
  }
})

vi.mock('./trial/run', () => {
  return {
    runTrial: vi.fn(async () => {
      return {}
    }),
  }
})

afterEach(() => {
  vi.clearAllMocks()
})

function createTrials() {
  const runners: Array<CopilotRunner> = ['copilot-cli', 'copilot-sdk', 'copilot-sdk', 'copilot-cli']
  return runners.map((runner, index) => {
    return {
      id: `trial-${index}`,
      runner,
    }
  })
}

test('selectPlanTrials preserves every runner and saved trial order by default', () => {
  const trials = createTrials()

  const selected = selectPlanTrials({
    trials,
  })

  expect(selected).toEqual(trials)
})

test('selectPlanTrials selects a runner without changing trial order', () => {
  const trials = createTrials()

  const selected = selectPlanTrials({
    trials,
    runner: 'copilot-sdk',
  })

  expect(selected).toEqual([trials[1], trials[2]])
})

test('selectPlanTrials selects a shard across all runners', () => {
  const trials = createTrials()

  const selected = selectPlanTrials({
    trials,
    shard: {
      order: 1,
      total: 2,
    },
  })

  expect(selected).toEqual([trials[0], trials[2]])
})

test('selectPlanTrials assigns shards before filtering by runner', () => {
  const trials = createTrials()

  const selected = selectPlanTrials({
    trials,
    runner: 'copilot-sdk',
    shard: {
      order: 1,
      total: 2,
    },
  })

  expect(selected).toEqual([trials[2]])
})

test('selectPlanTrials allows a shard without trials for a runner present in the full plan', () => {
  const trials = createTrials()

  const selected = selectPlanTrials({
    trials,
    runner: 'copilot-sdk',
    shard: {
      order: 1,
      total: 4,
    },
  })

  expect(selected).toEqual([])
})

test('selectPlanTrials rejects a runner absent from the full plan, even when the shard is empty', () => {
  const trials = createTrials().filter(trial => {
    return trial.runner === 'copilot-cli'
  })

  expect(() => {
    selectPlanTrials({
      trials,
      runner: 'copilot-sdk',
      shard: {
        order: 4,
        total: 4,
      },
    })
  }).toThrow(
    'No trials found for runner "copilot-sdk" in the saved plan. Add "copilot-sdk" to the configuration\'s runners and create a new plan.',
  )
})

function createScenarioTrial(id: string, scenarioId: string, directory = 'test'): Trial {
  return {
    id,
    scenario: {
      id: scenarioId,
      directory,
    },
  } as unknown as Trial
}

async function runTestPlan(trials: Array<Trial>) {
  return await runPlan({
    artifactsDirectory: '/artifacts',
    copilotConcurrency: 1,
    containerConcurrency: 1,
    copilotToken: 'token',
    host: VirtualHost.create(),
    plan: {
      trials,
    },
  })
}

test('runPlan removes scenario images after the last trial for each scenario', async () => {
  const events: Array<string> = []
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    events.push(`run ${trial.id}`)
    return {} as Awaited<ReturnType<typeof runTrial>>
  })
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    events.push(`remove ${image.tagName}`)
  })

  await runTestPlan([createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b'), createScenarioTrial('a-2', 'a')])

  expect(events).toEqual([
    'run a-1',
    'run b-1',
    'remove agent-eval/scenarios/b:test',
    'run a-2',
    'remove agent-eval/scenarios/a:test',
  ])
})

test('runPlan removes scenario images after a trial fails every attempt', async () => {
  const failure = new Error('Trial failed')
  vi.mocked(runTrial).mockRejectedValue(failure)
  vi.mocked(removeScenarioImage).mockResolvedValue()

  await expect(runTestPlan([createScenarioTrial('a-1', 'a')])).rejects.toBe(failure)

  expect(runTrial).toHaveBeenCalledTimes(4)
  expect(removeScenarioImage).toHaveBeenCalledExactlyOnceWith({
    tagName: 'agent-eval/scenarios/a:test',
  })
})

test('runPlan keeps trial results when removing a scenario image fails', async () => {
  vi.mocked(runTrial).mockResolvedValue({} as Awaited<ReturnType<typeof runTrial>>)
  vi.mocked(removeScenarioImage).mockRejectedValue(new Error('Image in use'))

  const {results} = await runTestPlan([createScenarioTrial('a-1', 'a')])

  expect(results).toHaveLength(1)
  expect(buildScenarioImage).toHaveBeenCalledOnce()
})

test('runPlan removes every image for scenarios that share an ID', async () => {
  vi.mocked(runTrial).mockResolvedValue({} as Awaited<ReturnType<typeof runTrial>>)
  vi.mocked(removeScenarioImage).mockResolvedValue()

  await runTestPlan([createScenarioTrial('a-1', 'a', 'first'), createScenarioTrial('a-2', 'a', 'second')])

  expect(vi.mocked(removeScenarioImage).mock.calls).toEqual([
    [
      {
        tagName: 'agent-eval/scenarios/a:first',
      },
    ],
    [
      {
        tagName: 'agent-eval/scenarios/a:second',
      },
    ],
  ])
})

test('runPlan builds images owned by each run', async () => {
  vi.mocked(runTrial).mockResolvedValue({} as Awaited<ReturnType<typeof runTrial>>)
  vi.mocked(removeScenarioImage).mockResolvedValue()

  await runTestPlan([createScenarioTrial('a-1', 'a'), createScenarioTrial('a-2', 'a')])
  await runTestPlan([createScenarioTrial('a-1', 'a')])

  const runs = vi.mocked(buildScenarioImage).mock.calls.map(([options]) => {
    return options.run
  })
  expect(runs[0]).toBe(runs[1])
  expect(runs[2]).not.toBe(runs[0])
})
