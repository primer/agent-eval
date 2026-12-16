import {afterEach, expect, test, vi} from 'vitest'
import type {CopilotRunner} from './copilot-runner'
import {VirtualHost} from './host'
import {runPlan, selectPlanTrials} from './plan'
import {buildScenarioImage, removeScenarioImage, type Scenario} from './scenario/scenario'
import {runTrial} from './trial/run'
import type {Trial} from './trial/trial'
import {checkContainerResources, logDockerInventory, pruneRunImages} from './docker'

vi.mock('./docker', async importOriginal => {
  const original = await importOriginal<typeof import('./docker')>()
  return {
    ...original,
    pruneRunImages: vi.fn(async () => {}),
    logDockerInventory: vi.fn(async () => {}),
    checkContainerResources: vi.fn(async () => {}),
    monitorHostResources: vi.fn(() => {
      return {
        async [Symbol.asyncDispose]() {},
      }
    }),
  }
})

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
  vi.mocked(buildScenarioImage).mockReset()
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

async function runTestPlan(
  trials: Array<Trial>,
  containerConcurrency = 1,
  host = VirtualHost.create(),
  scenarioImageCacheSize?: number,
) {
  return await runPlan({
    artifactsDirectory: '/artifacts',
    copilotConcurrency: 1,
    containerConcurrency,
    copilotToken: 'token',
    host,
    plan: {
      trials,
    },
    scenarioImageCacheSize,
  })
}

test('runPlan removes cached scenario images after all trials settle', async () => {
  const events: Array<string> = []
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    events.push(`run ${trial.id}`)
    return {} as Awaited<ReturnType<typeof runTrial>>
  })
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    events.push(`remove ${image.tagName}`)
  })

  await runTestPlan([createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b'), createScenarioTrial('a-2', 'a')])

  expect(events.slice(0, 3)).toEqual(expect.arrayContaining(['run a-1', 'run b-1', 'run a-2']))
  expect(events.slice(3)).toEqual(['remove agent-eval/scenarios/a:test', 'remove agent-eval/scenarios/b:test'])
})

test('runPlan bounds cached images and rebuilds the least recently used scenario', async () => {
  const events: Array<string> = []
  const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()
  if (!buildImage) {
    throw new Error('Expected the scenario image builder mock to have an implementation')
  }

  vi.mocked(buildScenarioImage).mockImplementation(async ({scenario}) => {
    const image = await buildImage({scenario})
    events.push(`build ${scenario.id}`)
    return image
  })
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    events.push(`remove ${image.tagName}`)
  })

  await runTestPlan(
    [
      createScenarioTrial('a-1', 'a'),
      createScenarioTrial('b-1', 'b'),
      createScenarioTrial('c-1', 'c'),
      createScenarioTrial('a-2', 'a'),
    ],
    1,
  )

  expect(events).toEqual([
    'build a',
    'build b',
    'remove agent-eval/scenarios/a:test',
    'build c',
    'remove agent-eval/scenarios/b:test',
    'build a',
    'remove agent-eval/scenarios/c:test',
    'remove agent-eval/scenarios/a:test',
  ])
})

test('runPlan uses the configured scenario image cache size', async () => {
  const events: Array<string> = []
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    events.push(`run ${trial.id}`)
    return {} as Awaited<ReturnType<typeof runTrial>>
  })
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    events.push(`remove ${image.tagName}`)
  })

  await runTestPlan(
    [createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b'), createScenarioTrial('c-1', 'c')],
    1,
    VirtualHost.create(),
    3,
  )

  expect(events).toEqual([
    'run a-1',
    'run b-1',
    'run c-1',
    'remove agent-eval/scenarios/a:test',
    'remove agent-eval/scenarios/b:test',
    'remove agent-eval/scenarios/c:test',
  ])
})

test('runPlan runs trials with ready images while another scenario image builds', async () => {
  const buildStarted = Promise.withResolvers<void>()
  const releaseBuild = Promise.withResolvers<void>()
  const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()!
  vi.mocked(buildScenarioImage).mockImplementation(async options => {
    if (options.scenario.id === 'slow') {
      buildStarted.resolve()
      await releaseBuild.promise
    }

    return await buildImage(options)
  })

  const run = runTestPlan([createScenarioTrial('slow-1', 'slow'), createScenarioTrial('a-1', 'a')], 1)
  const settled = run.then(
    () => {},
    () => {},
  )

  try {
    await buildStarted.promise
    await vi.waitFor(() => {
      expect(runTrial).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({trial: expect.objectContaining({id: 'a-1'})}),
      )
    })

    releaseBuild.resolve()
    await expect(run).resolves.toMatchObject({
      results: [{trial: {id: 'slow-1'}}, {trial: {id: 'a-1'}}],
    })
  } finally {
    releaseBuild.resolve()
    await settled
  }
})

test('runPlan reserves scenario images in plan order', async () => {
  const events: Array<string> = []
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    events.push(`run ${trial.id}`)
    return {} as Awaited<ReturnType<typeof runTrial>>
  })

  await runTestPlan(
    [createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b'), createScenarioTrial('a-2', 'a')],
    1,
    VirtualHost.create(),
    1,
  )

  expect(events).toEqual(['run a-1', 'run b-1', 'run a-2'])
})

test.each([
  {
    containerConcurrency: 2,
    scenarioImageCacheSize: 2,
  },
  {
    containerConcurrency: 3,
    scenarioImageCacheSize: 1,
  },
])(
  'runPlan completes every trial with cache size $scenarioImageCacheSize and container concurrency $containerConcurrency',
  async ({containerConcurrency, scenarioImageCacheSize}) => {
    const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()!
    vi.mocked(buildScenarioImage).mockImplementation(async options => {
      // Finish builds out of order.
      await new Promise(resolve => setTimeout(resolve, options.scenario.id === 'a' ? 5 : 0))
      return await buildImage(options)
    })
    vi.mocked(runTrial).mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 1))
      return {} as Awaited<ReturnType<typeof runTrial>>
    })
    const trials = ['a', 'b', 'c', 'a', 'b', 'd', 'c', 'a'].map((scenario, index) => {
      return createScenarioTrial(`${scenario}-${index}`, scenario)
    })

    const {results} = await runTestPlan(trials, containerConcurrency, VirtualHost.create(), scenarioImageCacheSize)

    expect(
      results.map(({trial}) => {
        return trial.id
      }),
    ).toEqual(
      trials.map(trial => {
        return trial.id
      }),
    )
  },
)

test('runPlan releases a scenario image when sandbox creation fails', async () => {
  const failure = new Error('Failed to create sandbox')
  const host = VirtualHost.create()
  const createSandbox = host.createSandbox.bind(host)
  vi.spyOn(host, 'createSandbox').mockImplementation(async options => {
    if (options?.dockerImage?.tagName === 'agent-eval/scenarios/a:test') {
      throw failure
    }

    return await createSandbox(options)
  })

  await expect(
    runTestPlan([createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b')], 1, host, 1),
  ).rejects.toBe(failure)

  expect(removeScenarioImage).toHaveBeenCalledWith({tagName: 'agent-eval/scenarios/a:test'})
  expect(runTrial).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({trial: expect.objectContaining({id: 'b-1'})}),
  )
})

test('runPlan reclaims idle run images before retrying an out-of-space image build', async () => {
  const activeTrialStarted = Promise.withResolvers<void>()
  const releaseActiveTrial = Promise.withResolvers<void>()
  const failedBuild = Promise.withResolvers<void>()
  const events: Array<string> = []
  const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()
  if (!buildImage) {
    throw new Error('Expected the scenario image builder mock to have an implementation')
  }

  vi.mocked(buildScenarioImage).mockImplementation(async options => {
    const {scenario} = options
    if (scenario.id === 'b' && !events.includes('failed build b')) {
      events.push('failed build b')
      failedBuild.resolve()
      throw new Error('failed to apply diff: no space left on device')
    }

    events.push(`build ${scenario.id}`)
    return await buildImage(options)
  })
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    if (trial.id === 'a-1') {
      activeTrialStarted.resolve()
      await releaseActiveTrial.promise
    }

    events.push(`run ${trial.id}`)
    return {} as Awaited<ReturnType<typeof runTrial>>
  })
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    events.push(`remove ${image.tagName}`)
  })

  const run = runTestPlan([createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b')], 2)
  const settled = run.then(
    () => {},
    () => {},
  )

  try {
    await Promise.all([activeTrialStarted.promise, failedBuild.promise])

    expect(events).not.toContain('remove agent-eval/scenarios/a:test')
    expect(events.filter(event => event === 'build b')).toHaveLength(0)

    releaseActiveTrial.resolve()

    await expect(run).resolves.toMatchObject({
      results: [{trial: {id: 'a-1'}}, {trial: {id: 'b-1'}}],
    })
  } finally {
    releaseActiveTrial.resolve()
    await settled
  }

  expect(events.indexOf('remove agent-eval/scenarios/a:test')).toBeLessThan(events.indexOf('build b'))
  expect(events.filter(event => event === 'failed build b')).toHaveLength(1)
  expect(pruneRunImages).toHaveBeenCalledTimes(2)
  expect(logDockerInventory).toHaveBeenCalledExactlyOnceWith('out of space')
})

test('runPlan does not repeat an out-of-space image build after recovery fails', async () => {
  vi.mocked(buildScenarioImage).mockRejectedValue(new Error('failed to export layer: no space left on device'))

  await expect(runTestPlan([createScenarioTrial('a-1', 'a')])).rejects.toThrow('no space left on device')

  expect(buildScenarioImage).toHaveBeenCalledTimes(2)
  expect(runTrial).not.toHaveBeenCalled()
})

test('runPlan shares the recovery retry limit across concurrent acquisitions of one scenario', async () => {
  const firstBuildStarted = Promise.withResolvers<void>()
  const releaseFirstBuild = Promise.withResolvers<void>()
  let buildCount = 0

  vi.mocked(buildScenarioImage).mockImplementation(async () => {
    buildCount += 1
    if (buildCount === 1) {
      firstBuildStarted.resolve()
      await releaseFirstBuild.promise
    }

    throw new Error('failed to export layer: no space left on device')
  })

  const run = runTestPlan(
    [createScenarioTrial('a-1', 'a'), createScenarioTrial('a-2', 'a')],
    2,
    VirtualHost.create(),
    1,
  )
  const settled = run.then(
    () => {},
    () => {},
  )

  try {
    await firstBuildStarted.promise
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(buildScenarioImage).toHaveBeenCalledOnce()

    releaseFirstBuild.resolve()

    await expect(run).rejects.toThrow('no space left on device')
  } finally {
    releaseFirstBuild.resolve()
    await settled
  }

  expect(buildScenarioImage).toHaveBeenCalledTimes(2)
  expect(runTrial).not.toHaveBeenCalled()
})

test('runPlan gates capacity waiters before recovering from an out-of-space image build', async () => {
  const failedBuild = Promise.withResolvers<void>()
  const recoveryStarted = Promise.withResolvers<void>()
  const releaseRecovery = Promise.withResolvers<void>()
  const events: Array<string> = []
  let firstBuild = true
  const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()
  if (!buildImage) {
    throw new Error('Expected the scenario image builder mock to have an implementation')
  }

  vi.mocked(buildScenarioImage).mockImplementation(async options => {
    if (options.scenario.id === 'a' && firstBuild) {
      firstBuild = false
      failedBuild.resolve()
      throw new Error('failed to apply diff: no space left on device')
    }

    events.push(`build ${options.scenario.id}`)
    return await buildImage(options)
  })
  vi.mocked(pruneRunImages).mockImplementationOnce(async () => {
    recoveryStarted.resolve()
    await releaseRecovery.promise
  })

  const run = runTestPlan(
    [createScenarioTrial('a-1', 'a'), createScenarioTrial('b-1', 'b')],
    2,
    VirtualHost.create(),
    1,
  )
  const settled = run.then(
    () => {},
    () => {},
  )

  try {
    await Promise.all([failedBuild.promise, recoveryStarted.promise])

    expect(events).not.toContain('build b')

    releaseRecovery.resolve()

    await expect(run).resolves.toMatchObject({
      results: [{trial: {id: 'a-1'}}, {trial: {id: 'b-1'}}],
    })
  } finally {
    releaseRecovery.resolve()
    await settled
  }

  expect(events).toContain('build b')
})

test('runPlan retries a transient out-of-space error from trial execution', async () => {
  vi.mocked(runTrial).mockRejectedValueOnce(new Error('temporary ENOSPC while saving trial artifacts'))

  await expect(runTestPlan([createScenarioTrial('a-1', 'a')])).resolves.toMatchObject({
    results: [{trial: {id: 'a-1'}}],
  })

  expect(runTrial).toHaveBeenCalledTimes(2)
  expect(buildScenarioImage).toHaveBeenCalledOnce()
})

test('runPlan shares concurrent scenario image builds after cache capacity waits', async () => {
  const trialIds = ['a-1', 'b-1', 'c-1', 'd-1', 'd-2', 'e-1', 'f-1', 'g-1']
  const trialStarted = new Map(
    trialIds.map(id => {
      return [id, Promise.withResolvers<void>()]
    }),
  )
  const trialReleases = new Map(
    trialIds.map(id => {
      return [id, Promise.withResolvers<void>()]
    }),
  )
  const removalIds = ['a', 'b']
  const removalStarted = new Map(
    removalIds.map(id => {
      return [id, Promise.withResolvers<void>()]
    }),
  )
  const removalReleases = new Map(
    removalIds.map(id => {
      return [id, Promise.withResolvers<void>()]
    }),
  )
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    const release = trialReleases.get(trial.id)
    const started = trialStarted.get(trial.id)
    if (!release || !started) {
      throw new Error(`Unexpected trial: ${trial.id}`)
    }

    started.resolve()
    if (['e-1', 'f-1', 'g-1'].includes(trial.id)) {
      return {} as Awaited<ReturnType<typeof runTrial>>
    }

    await release.promise
    return {} as Awaited<ReturnType<typeof runTrial>>
  })
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    const scenarioId = removalIds.find(id => {
      return image.tagName === `agent-eval/scenarios/${id}:test`
    })
    if (!scenarioId) {
      return
    }

    removalStarted.get(scenarioId)?.resolve()
    await removalReleases.get(scenarioId)?.promise
  })

  const run = runTestPlan(
    [
      createScenarioTrial('a-1', 'a'),
      createScenarioTrial('b-1', 'b'),
      createScenarioTrial('c-1', 'c'),
      createScenarioTrial('d-1', 'd'),
      createScenarioTrial('d-2', 'd'),
      createScenarioTrial('e-1', 'e'),
      createScenarioTrial('f-1', 'f'),
      createScenarioTrial('g-1', 'g'),
    ],
    2,
  )
  const settled = run.then(
    () => {},
    () => {},
  )

  try {
    await Promise.all(['a-1', 'b-1'].map(id => trialStarted.get(id)!.promise))

    trialReleases.get('a-1')!.resolve()
    await Promise.all([trialStarted.get('c-1')!.promise, removalStarted.get('a')!.promise])

    trialReleases.get('b-1')!.resolve()
    trialReleases.get('c-1')!.resolve()
    removalReleases.get('a')!.resolve()
    removalReleases.get('b')!.resolve()

    await Promise.all(['d-1', 'd-2'].map(id => trialStarted.get(id)!.promise))
    trialReleases.get('d-1')!.resolve()
    await trialStarted.get('g-1')!.promise

    expect(
      vi.mocked(buildScenarioImage).mock.calls.filter(([{scenario}]) => {
        return scenario.id === 'd'
      }),
    ).toHaveLength(1)
    expect(
      vi.mocked(removeScenarioImage).mock.calls.some(([image]) => {
        return image.tagName === 'agent-eval/scenarios/d:test'
      }),
    ).toBe(false)
  } finally {
    for (const release of trialReleases.values()) {
      release.resolve()
    }
    for (const release of removalReleases.values()) {
      release.resolve()
    }
    await settled
    vi.mocked(runTrial).mockResolvedValue({} as Awaited<ReturnType<typeof runTrial>>)
    vi.mocked(removeScenarioImage).mockResolvedValue()
  }

  await expect(run).resolves.toBeDefined()
})

test('runPlan forwards the configured host to scenario image builds', async () => {
  const host = VirtualHost.create()

  await runTestPlan([createScenarioTrial('a-1', 'a')], 1, host)

  expect(buildScenarioImage).toHaveBeenCalledWith(
    expect.objectContaining({
      host,
    }),
  )
})

test('runPlan rebuilds a scenario image when eviction fails after partial removal', async () => {
  vi.mocked(runTrial).mockResolvedValue({} as Awaited<ReturnType<typeof runTrial>>)
  vi.mocked(removeScenarioImage).mockRejectedValueOnce(new Error('Failed to remove scenario image'))

  await runTestPlan(
    [
      createScenarioTrial('a-1', 'a'),
      createScenarioTrial('b-1', 'b'),
      createScenarioTrial('c-1', 'c'),
      createScenarioTrial('a-2', 'a'),
    ],
    1,
  )

  expect(
    vi.mocked(buildScenarioImage).mock.calls.filter(([{scenario}]) => {
      return scenario.id === 'a'
    }),
  ).toHaveLength(2)
})

test('runPlan rejects new admissions until failed evictions reclaim capacity', async () => {
  const failure = new Error('Failed to remove scenario image')
  vi.mocked(removeScenarioImage).mockRejectedValue(failure)

  await expect(
    runTestPlan(
      [
        createScenarioTrial('a-1', 'a'),
        createScenarioTrial('b-1', 'b'),
        createScenarioTrial('c-1', 'c'),
        createScenarioTrial('a-2', 'a'),
      ],
      1,
      VirtualHost.create(),
      1,
    ),
  ).rejects.toBe(failure)

  expect(buildScenarioImage).toHaveBeenCalledOnce()
  expect(runTrial).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({trial: expect.objectContaining({id: 'a-1'})}),
  )
  expect(removeScenarioImage).toHaveBeenLastCalledWith({tagName: 'agent-eval/scenarios/a:test'})
  vi.mocked(removeScenarioImage).mockResolvedValue()
})

test.each([false, true])(
  'runPlan rebuilds all cached aliases after eviction (partial removal failure: %s)',
  async fail => {
    const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()!
    const images = new Set<string>()
    vi.mocked(removeScenarioImage).mockImplementation(async image => {
      images.delete(image.tagName)
      if (fail) {
        fail = false
        throw new Error('Failed after partial removal')
      }
    })
    vi.mocked(runTrial).mockImplementation(async ({trial}) => {
      expect(images.has(trial.scenario.id)).toBe(true)
      return {} as Awaited<ReturnType<typeof runTrial>>
    })

    await vi.mocked(buildScenarioImage).withImplementation(
      async ({scenario}) => {
        images.add(scenario.id)
        return {...(await buildImage({scenario})), tagName: scenario.id}
      },
      async () => {
        const {results} = await runTestPlan([
          createScenarioTrial('a-1', 'shared', 'first'),
          createScenarioTrial('b-1', 'shared', 'second'),
          createScenarioTrial('c-1', 'other'),
          createScenarioTrial('b-2', 'shared', 'second'),
        ])

        expect(results).toHaveLength(4)
        expect(buildScenarioImage).toHaveBeenCalledTimes(4)
      },
    )

    expect(images.size).toBe(0)
  },
)

test('runPlan keeps shared image tags while any alias is leased', async () => {
  const buildImage = vi.mocked(buildScenarioImage).getMockImplementation()!
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const removed: Array<string> = []
  vi.mocked(removeScenarioImage).mockImplementation(async image => {
    removed.push(image.tagName)
  })
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    if (trial.id === 'b-1') {
      await release.promise
    }
    if (trial.id === 'd-1') {
      started.resolve()
    }
    return {} as Awaited<ReturnType<typeof runTrial>>
  })

  await vi.mocked(buildScenarioImage).withImplementation(
    async ({scenario}) => ({...(await buildImage({scenario})), tagName: scenario.id}),
    async () => {
      const run = runTestPlan(
        [
          createScenarioTrial('a-1', 'shared', 'first'),
          createScenarioTrial('b-1', 'shared', 'second'),
          createScenarioTrial('c-1', 'c'),
          createScenarioTrial('d-1', 'd'),
        ],
        2,
        VirtualHost.create(),
        3,
      )
      const settled = run.catch(() => {})

      try {
        await started.promise
        expect(removed).toEqual(['c'])
      } finally {
        release.resolve()
        await settled
      }

      await expect(run).resolves.toBeDefined()
    },
  )

  expect(removed.filter(tag => tag === 'shared')).toHaveLength(1)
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
  expect(pruneRunImages).toHaveBeenCalledOnce()
})

test('runPlan waits for other trials before cleaning images after a failure', async () => {
  const failure = new Error('Trial failed')
  let resolveSlowTrial: (() => void) | undefined
  vi.mocked(runTrial).mockImplementation(async ({trial}) => {
    if (trial.id === 'slow') {
      await new Promise<void>(resolve => {
        resolveSlowTrial = resolve
      })
      return {} as Awaited<ReturnType<typeof runTrial>>
    }

    throw failure
  })

  const run = runTestPlan([createScenarioTrial('failing', 'a'), createScenarioTrial('slow', 'b')], 2)

  await vi.waitFor(() => {
    expect(
      vi.mocked(runTrial).mock.calls.some(([options]) => {
        return options.trial.id === 'slow'
      }),
    ).toBe(true)
  })
  expect(pruneRunImages).not.toHaveBeenCalled()

  if (!resolveSlowTrial) {
    throw new Error('Expected the slow trial to be running')
  }
  resolveSlowTrial()

  await expect(run).rejects.toBe(failure)
  expect(pruneRunImages).toHaveBeenCalledOnce()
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
  expect(runs).toHaveLength(2)
  expect(runs[1]).not.toBe(runs[0])
  expect(pruneRunImages).toHaveBeenCalledTimes(2)
  expect(pruneRunImages).toHaveBeenNthCalledWith(1, runs[0])
  expect(pruneRunImages).toHaveBeenNthCalledWith(2, runs[1])
})

test('runPlan creates each sandbox with the container resource limits', async () => {
  const host = VirtualHost.create()
  const createSandbox = vi.spyOn(host, 'createSandbox')
  const containerResources = {memoryBytes: 4 * 1024 ** 3, cpus: 2}

  await runPlan({
    artifactsDirectory: '/artifacts',
    copilotConcurrency: 1,
    containerConcurrency: 1,
    containerResources,
    copilotToken: 'token',
    host,
    plan: {
      trials: [createScenarioTrial('a-1', 'a')],
    },
  })

  expect(createSandbox).toHaveBeenCalledWith(expect.objectContaining({resources: containerResources}))
})

test('runPlan rejects unsupported container resource limits before building images', async () => {
  const failure = new Error('Cannot limit containers to 64 CPUs because Docker has 4 CPUs available')
  vi.mocked(checkContainerResources).mockRejectedValueOnce(failure)

  await expect(
    runPlan({
      artifactsDirectory: '/artifacts',
      copilotConcurrency: 1,
      containerConcurrency: 1,
      containerResources: {cpus: 64},
      copilotToken: 'token',
      host: VirtualHost.create(),
      plan: {
        trials: [createScenarioTrial('a-1', 'a')],
      },
    }),
  ).rejects.toBe(failure)

  expect(buildScenarioImage).not.toHaveBeenCalled()
  expect(runTrial).not.toHaveBeenCalled()
})
