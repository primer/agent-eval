import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {afterEach, describe, expect, test, vi} from 'vitest'
import {parseBenchmarkTrialOutput, type BenchmarkOutput} from '../benchmark/output'
import {
  parseExperimentOutputFile,
  parseExperimentTrialOutput,
  writeExperimentOutput,
  type ExperimentOutput,
} from '../experiment/output'
import {SystemHost, VirtualHost} from '../host'
import {createRunStore, parseRunRecord, type SaveRunOptions} from './store'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const firstId = '00000000-0000-4000-8000-000000000001'
const secondId = '00000000-0000-4000-8000-000000000002'

function experimentFixture(): ExperimentOutput {
  const file = parseExperimentOutputFile({
    id: 'example',
    scenarios: {
      example: {id: 'example', directory: '/scenario', prompt: 'Create a page', tags: [], judges: []},
    },
    treatments: {control: {id: 'control', name: 'Control'}},
    trials: {},
  })
  const trial = parseExperimentTrialOutput(
    {
      id: 'trial',
      model: {name: 'gpt-5.5', reasoningEffort: 'medium'},
      scenarioId: 'example',
      treatmentId: 'control',
      agent: {sessions: []},
      artifacts: {
        directory: '/artifacts/trial',
        copilotConfigDirectory: '/artifacts/trial/copilot',
        skillsConfigDirectory: '/artifacts/trial/skills',
        walkthroughDirectory: '/artifacts/trial/walkthrough',
        workspaceDirectory: '/artifacts/trial/workspace',
      },
      checks: [],
      judges: [],
      walkthrough: {type: 'Unavailable'},
    },
    new Map(),
  )
  return {
    id: file.id,
    capabilities: new Map(),
    scenarios: new Map(Object.entries(file.scenarios)),
    treatments: new Map(Object.entries(file.treatments)),
    trials: new Map([['trial', trial]]),
  }
}

function benchmarkFixture(): BenchmarkOutput {
  const experiment = experimentFixture()
  const capabilities = new Map([['components', {id: 'components', name: 'Components', scenarioIds: ['example']}]])
  return {
    ...experiment,
    capabilities,
    trials: new Map(
      Array.from(experiment.trials, ([id, trial]) => [
        id,
        parseBenchmarkTrialOutput({...trial, capabilityId: 'components'}, capabilities),
      ]),
    ),
  }
}

describe('RunStore.save', () => {
  test.each([
    {kind: 'benchmark', output: benchmarkFixture()},
    {kind: 'experiment', output: experimentFixture()},
  ] satisfies SaveRunOptions[])('round-trips a versioned $kind snapshot', async options => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})

    const record = await store.save({...options, id: firstId})
    const run = await store.get(firstId)

    expect(record).toMatchObject({
      schemaVersion: 1,
      id: firstId,
      kind: options.kind,
      outputId: 'example',
      trialCount: 1,
    })
    expect(run?.output).toEqual(options.output)
    expect(await store.getTrial(firstId, 'trial')).toEqual(options.output.trials.get('trial'))
  })

  test('deduplicates immutable objects across concurrent runs', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()

    const records = await Promise.all(Array.from({length: 20}, () => store.save({kind: 'experiment', output})))

    expect(new Set(records.map(record => record.id)).size).toBe(20)
    expect((await store.list()).runs).toHaveLength(20)
    expect(await host.fs.promises.readdir('/data/store/objects')).toHaveLength(2)
    for (const record of records) {
      expect((await store.get(record.id))?.output).toEqual(output)
    }
  })

  test('never overwrites an existing run ID, including concurrent writers', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()

    const results = await Promise.allSettled([
      store.save({kind: 'experiment', output, id: firstId}),
      store.save({kind: 'experiment', output: {...output, id: 'other'}, id: firstId}),
    ])

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejection = results.find(result => result.status === 'rejected')
    expect(rejection).toMatchObject({reason: {code: 'EEXIST'}})
    const winner = results.find(result => result.status === 'fulfilled')
    expect((await store.get(firstId))?.output.id).toBe(
      winner?.status === 'fulfilled' ? winner.value.outputId : undefined,
    )
    expect(await host.fs.promises.readdir('/data/store/runs')).toEqual([`${firstId}.json`])
  })

  test('does not expose a run while its objects are being written', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const link = host.fs.promises.link.bind(host.fs.promises)
    vi.spyOn(host.fs.promises, 'link').mockImplementation(async (source, target) => {
      if (String(target).includes('/objects/')) {
        entered.resolve()
        await release.promise
      }
      return link(source, target)
    })
    const saving = store.save({kind: 'experiment', output: experimentFixture(), id: firstId})
    try {
      await entered.promise
      expect(await store.list()).toEqual({runs: [], nextCursor: null})
      expect(await store.get(firstId)).toBeUndefined()
    } finally {
      release.resolve()
      await saving
    }

    expect((await store.list()).runs.map(run => run.id)).toEqual([firstId])
  })

  test.each(['objects', 'runs'])('cleans temporary files and rejects failed %s publication', async destination => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const link = host.fs.promises.link.bind(host.fs.promises)
    vi.spyOn(host.fs.promises, 'link').mockImplementation(async (source, target) => {
      if (String(target).includes(`/${destination}/`)) {
        throw new Error('disk failure')
      }
      return link(source, target)
    })

    await expect(store.save({kind: 'experiment', output: experimentFixture(), id: firstId})).rejects.toThrow(
      'disk failure',
    )

    expect(await store.list()).toEqual({runs: [], nextCursor: null})
    expect((await host.fs.promises.readdir('/data/store/objects')).some(name => name.startsWith('.pending-'))).toBe(
      false,
    )
    expect(await host.fs.promises.readdir('/data/store/runs')).toEqual([])
  })

  test('rejects inconsistent trial metadata before writing anything', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()
    output.trials = new Map(Array.from(output.trials, ([id, trial]) => [id, {...trial, scenarioId: 'missing'}]))

    await expect(store.save({kind: 'experiment', output})).rejects.toThrow('Unknown scenario')
    expect(host.fs.existsSync('/data/store')).toBe(false)
  })

  test('rejects a missing storage parent without creating an unflushed ancestor tree', async () => {
    const host = VirtualHost.create()
    const store = createRunStore({host, directory: '/missing/store'})

    await expect(store.save({kind: 'experiment', output: experimentFixture()})).rejects.toMatchObject({code: 'ENOENT'})
    expect(host.fs.existsSync('/missing')).toBe(false)
  })

  test('bounds parallel trial persistence without serializing all writes', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()
    const trial = output.trials.get('trial')!
    output.trials = new Map(
      Array.from({length: 20}, (_, index) => {
        const id = `trial-${index}`
        return [id, {...trial, id}]
      }),
    )
    const saturated = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const link = host.fs.promises.link.bind(host.fs.promises)
    let active = 0
    let maximum = 0
    vi.spyOn(host.fs.promises, 'link').mockImplementation(async (source, target) => {
      if (!String(target).includes('/objects/')) {
        return link(source, target)
      }
      active++
      maximum = Math.max(maximum, active)
      if (active === 8) {
        saturated.resolve()
      }
      try {
        await release.promise
        return await link(source, target)
      } finally {
        active--
      }
    })
    const saving = store.save({kind: 'experiment', output})
    try {
      await saturated.promise
      expect(active).toBe(8)
    } finally {
      release.resolve()
      await saving
    }

    expect(maximum).toBe(8)
    expect(active).toBe(0)
    expect((await store.list()).runs[0].trialCount).toBe(20)
  })

  test('rejects file flush failures before publishing and cleans the temporary file', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const open = host.fs.promises.open.bind(host.fs.promises)
    vi.spyOn(host.fs.promises, 'open').mockImplementation(async (filepath, flags, mode) => {
      const handle = await open(filepath, flags, mode)
      if (String(filepath).includes('.pending-')) {
        vi.spyOn(handle, 'sync').mockRejectedValue(new Error('flush failed'))
      }
      return handle
    })

    await expect(store.save({kind: 'experiment', output: experimentFixture(), id: firstId})).rejects.toThrow(
      'flush failed',
    )

    expect(await store.list()).toEqual({runs: [], nextCursor: null})
    expect(await host.fs.promises.readdir('/data/store/objects')).toEqual([])
  })

  test('surfaces a post-publication flush failure without destroying the complete snapshot', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()
    const open = host.fs.promises.open.bind(host.fs.promises)
    vi.spyOn(host.fs.promises, 'open').mockImplementation(async (filepath, flags, mode) => {
      const handle = await open(filepath, flags, mode)
      if (String(filepath) === '/data/store/runs') {
        vi.spyOn(handle, 'sync').mockRejectedValue(new Error('directory flush failed'))
      }
      return handle
    })

    await expect(store.save({kind: 'experiment', output, id: firstId})).rejects.toThrow('directory flush failed')

    expect((await store.get(firstId))?.output).toEqual(output)
    expect(await host.fs.promises.readdir('/data/store/runs')).toEqual([`${firstId}.json`])
  })
})

describe('RunStore.list', () => {
  test('returns an empty page for a new store without creating it', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})

    expect(await store.list()).toEqual({runs: [], nextCursor: null})
    expect(host.fs.existsSync('/data/store')).toBe(false)
  })

  test('filters and paginates newest first with a deterministic tie breaker', async () => {
    vi.useFakeTimers({toFake: ['Date']})
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    await store.save({kind: 'experiment', output: experimentFixture(), id: firstId})
    await store.save({kind: 'experiment', output: experimentFixture(), id: secondId})
    vi.setSystemTime(new Date('2026-01-02T00:00:00Z'))
    const benchmark = await store.save({kind: 'benchmark', output: benchmarkFixture()})

    const first = await store.list({kind: 'experiment', outputId: 'example', limit: 1})
    const second = await store.list({kind: 'experiment', outputId: 'example', limit: 1, after: first.nextCursor!})

    expect(first.runs.map(run => run.id)).toEqual([secondId])
    expect(first.nextCursor).toBe(secondId)
    expect(second.runs.map(run => run.id)).toEqual([firstId])
    expect(second.nextCursor).toBeNull()
    expect((await store.list()).runs.map(run => run.id)).toEqual([benchmark.id, secondId, firstId])
    await expect(store.list({kind: 'benchmark', after: firstId})).rejects.toThrow('Unknown run cursor')
  })

  test.each([0, 1001, 1.5])('rejects invalid page size %s', async limit => {
    const store = createRunStore({host: VirtualHost.create({data: {}}), directory: '/data/store'})
    await expect(store.list({limit})).rejects.toThrow()
  })

  test('surfaces damaged run records rather than silently omitting runs', async () => {
    const host = VirtualHost.create({data: {store: {runs: {[`${firstId}.json`]: '{"schemaVersion":99}'}}}})
    const store = createRunStore({host, directory: '/data/store'})

    await expect(store.list()).rejects.toThrow()
  })
})

describe('RunStore.get', () => {
  test('distinguishes missing runs and trials from corrupt data', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})

    expect(await store.get(firstId)).toBeUndefined()
    expect(await store.getTrial(firstId, 'trial')).toBeUndefined()
    const record = await store.save({kind: 'experiment', output: experimentFixture(), id: firstId})
    expect(await store.getTrial(firstId, 'missing')).toBeUndefined()
    await host.fs.promises.writeFile(`/data/store/objects/${record.outputDigest}.json`, '{}')

    await expect(store.get(firstId)).rejects.toThrow('checksum mismatch')
    await expect(store.getTrial(firstId, 'trial')).rejects.toThrow('checksum mismatch')
    expect((await store.list()).runs).toEqual([record])
  })

  test('loads a single trial without reading unrelated trial objects', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()
    const trial = output.trials.get('trial')!
    output.trials.set('other', {...trial, id: 'other'})
    const record = await store.save({kind: 'experiment', output, id: firstId})
    const file = JSON.parse(await host.fs.promises.readFile(`/data/store/objects/${record.outputDigest}.json`, 'utf8'))
    await host.fs.promises.unlink(path.join('/data/store', file.trials.other))

    expect(await store.getTrial(firstId, 'trial')).toEqual(trial)
    await expect(store.get(firstId)).rejects.toThrow('does not exist')
  })

  test('rejects path traversal in run IDs', async () => {
    const store = createRunStore({host: VirtualHost.create({data: {}}), directory: '/data/store'})
    await expect(store.get('../secret')).rejects.toThrow()
    await expect(store.save({kind: 'experiment', output: experimentFixture(), id: '../secret'})).rejects.toThrow()
  })
})

describe('RunStore.import', () => {
  test('imports legacy bundles and remains readable without the source JSON', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()
    await writeExperimentOutput({host, output, outputPath: '/bundle/output.json'})
    const file = JSON.parse(await host.fs.promises.readFile('/bundle/output.json', 'utf8'))
    delete file.schemaVersion
    await host.fs.promises.writeFile('/bundle/output.json', JSON.stringify(file))
    const trialPath = '/artifacts/trial/trial.json'
    const trial = JSON.parse(await host.fs.promises.readFile(trialPath, 'utf8'))
    delete trial.schemaVersion
    delete trial.runner
    await host.fs.promises.writeFile(trialPath, JSON.stringify(trial))
    // A legacy portable bundle stores its trial JSON inside the bundle.
    await host.fs.promises.mkdir('/bundle/artifacts', {recursive: true})
    await host.fs.promises.copyFile(trialPath, '/bundle/artifacts/trial.json')
    file.trials.trial = 'artifacts/trial.json'
    await host.fs.promises.writeFile('/bundle/output.json', JSON.stringify(file))

    const record = await store.import({kind: 'experiment', outputPath: '/bundle/output.json'})
    await host.fs.promises.unlink('/bundle/output.json')
    await host.fs.promises.unlink('/bundle/artifacts/trial.json')

    expect((await store.get(record.id))?.output).toEqual(output)
  })

  test('output writers optionally publish a snapshot while retaining the legacy bundle', async () => {
    const host = VirtualHost.create({data: {}})
    const store = createRunStore({host, directory: '/data/store'})
    const output = experimentFixture()

    await writeExperimentOutput({host, output, outputPath: '/bundle/output.json', store})

    expect(host.fs.existsSync('/bundle/output.json')).toBe(true)
    const {runs} = await store.list()
    expect(runs).toHaveLength(1)
    expect((await store.get(runs[0].id))?.output).toEqual(output)
  })
})

test('parseRunRecord rejects unsupported versions rather than interpreting them as current', () => {
  expect(() => parseRunRecord({schemaVersion: 2})).toThrow()
})

test('RunStore publishes durable snapshots on a real local filesystem', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-eval-store-'))
  try {
    const host = await SystemHost.create()
    const storeDirectory = path.join(directory, 'history')
    const store = createRunStore({host, directory: storeDirectory})
    const output = benchmarkFixture()
    const record = await store.save({kind: 'benchmark', output})
    const reopened = createRunStore({directory: storeDirectory})

    expect((await reopened.get(record.id))?.output).toEqual(output)
    expect((await reopened.list()).runs).toEqual([record])
    await expect(reopened.save({kind: 'benchmark', output, id: record.id})).rejects.toMatchObject({code: 'EEXIST'})
    expect((await fs.readdir(path.join(storeDirectory, 'runs'))).some(name => name.startsWith('.pending-'))).toBe(false)
  } finally {
    await fs.rm(directory, {recursive: true, force: true})
  }
})
