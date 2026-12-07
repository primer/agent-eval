import {createHash, randomUUID} from 'node:crypto'
import path from 'node:path'
import * as z from 'zod/mini'
import {
  parseBenchmarkOutputFile,
  parseBenchmarkTrialOutput,
  mergeBenchmarkOutputFiles,
  type BenchmarkOutput,
  type BenchmarkOutputFile,
  type BenchmarkTrialOutput,
} from '../benchmark/output'
import {
  parseExperimentOutputFile,
  parseExperimentTrialOutput,
  mergeExperimentOutputFiles,
  type ExperimentOutput,
  type ExperimentOutputFile,
  type ExperimentTrialOutput,
} from '../experiment/output'
import {DefaultHost, type Host} from '../host'
import {resolveTrialArtifactsPath} from '../result-path'
import {isFileSystemError, mapConcurrent, syncDirectory, writeImmutableFile} from './files'

const RunKindSchema = z.enum(['benchmark', 'experiment'])
const RunIdSchema = z.uuid()
const DigestSchema = z.string().check(z.regex(/^[a-f0-9]{64}$/))
const ObjectReferenceSchema = z.string().check(z.regex(/^objects\/[a-f0-9]{64}\.json$/))
const RunRecordSchema = z.object({
  schemaVersion: z.literal(1),
  id: RunIdSchema,
  kind: RunKindSchema,
  outputId: z.string(),
  createdAt: z.iso.datetime(),
  trialCount: z.int().check(z.minimum(0)),
  outputDigest: DigestSchema,
})

type RunRecord = z.infer<typeof RunRecordSchema>
type RunKind = RunRecord['kind']
type StoredRun =
  | (RunRecord & {kind: 'benchmark'; output: BenchmarkOutput})
  | (RunRecord & {kind: 'experiment'; output: ExperimentOutput})
type SaveRunOptions = (
  {kind: 'benchmark'; output: BenchmarkOutput} | {kind: 'experiment'; output: ExperimentOutput}
) & {id?: string}
type ImportRunOptions = {kind: RunKind; outputPath: string; id?: string}
type ListRunsOptions = {kind?: RunKind; outputId?: string; limit?: number; after?: string}
type RunPage = {runs: RunRecord[]; nextCursor: string | null}
type RunStoreOptions = {directory: string; host?: Host}

const ListRunsOptionsSchema = z.object({
  kind: z.optional(RunKindSchema),
  outputId: z.optional(z.string()),
  limit: z._default(z.int().check(z.minimum(1), z.maximum(1000)), 50),
  after: z.optional(RunIdSchema),
})

function parseRunRecord(input: unknown): RunRecord {
  return RunRecordSchema.parse(input)
}

function digest(contents: string): string {
  return createHash('sha256').update(contents).digest('hex')
}

function parseReference(reference: string): string {
  return path.posix.basename(ObjectReferenceSchema.parse(reference), '.json')
}

function assertTrialReferences(
  output: BenchmarkOutputFile | ExperimentOutputFile,
  key: string,
  trial: BenchmarkTrialOutput | ExperimentTrialOutput,
): void {
  if (trial.id !== key) {
    throw new Error(`Mismatched trial ID: "${key}" !== "${trial.id}"`)
  }
  if (!Object.hasOwn(output.scenarios, trial.scenarioId)) {
    throw new Error(`Unknown scenario "${trial.scenarioId}" in trial "${key}"`)
  }
  if (!Object.hasOwn(output.treatments, trial.treatmentId)) {
    throw new Error(`Unknown treatment "${trial.treatmentId}" in trial "${key}"`)
  }
}

class RunStore {
  readonly directory: string
  readonly #host: Host

  constructor({directory, host = DefaultHost}: RunStoreOptions) {
    this.directory = path.resolve(z.string().check(z.minLength(1)).parse(directory))
    this.#host = host
  }

  async save(options: SaveRunOptions): Promise<RunRecord> {
    const id = RunIdSchema.parse(options.id ?? randomUUID())
    const kind = RunKindSchema.parse(options.kind)
    const output = options.output
    const input = {
      schemaVersion: 1,
      id: output.id,
      capabilities: Object.fromEntries(output.capabilities),
      scenarios: Object.fromEntries(output.scenarios),
      treatments: Object.fromEntries(output.treatments),
      trials: {},
    }
    const file = kind === 'benchmark' ? parseBenchmarkOutputFile(input) : parseExperimentOutputFile(input)
    const capabilities = new Map(Object.entries(file.capabilities))
    // Parse everything before effects, including IDs and membership across metadata.
    const trials = Array.from(output.trials, ([key, value]) => {
      const trial =
        kind === 'benchmark'
          ? parseBenchmarkTrialOutput(value, capabilities)
          : parseExperimentTrialOutput(value, capabilities)
      assertTrialReferences(file, key, trial)
      const contents = JSON.stringify(trial)
      return {key, contents, digest: digest(contents)}
    })
    file.trials = Object.fromEntries(trials.map(trial => [trial.key, `objects/${trial.digest}.json`]))
    const contents = JSON.stringify(file)
    const record = parseRunRecord({
      schemaVersion: 1,
      id,
      kind,
      outputId: file.id,
      createdAt: new Date().toISOString(),
      trialCount: trials.length,
      outputDigest: digest(contents),
    })

    await this.#initialize()
    await mapConcurrent(trials, trial => this.#writeObject(trial.digest, trial.contents))
    await this.#writeObject(record.outputDigest, contents)
    // The record is the commit point. Readers never discover partially written runs.
    await writeImmutableFile(this.#host, this.#recordPath(id), JSON.stringify(record))
    return record
  }

  async import({kind, outputPath, id}: ImportRunOptions): Promise<RunRecord> {
    RunKindSchema.parse(kind)
    const filepath = path.resolve(outputPath)
    const contents: unknown = JSON.parse(await this.#host.fs.promises.readFile(filepath, 'utf8'))
    const outputDirectory = path.dirname(filepath)
    if (kind === 'benchmark') {
      const output = await mergeBenchmarkOutputFiles({
        host: this.#host,
        outputs: [parseBenchmarkOutputFile(contents)],
        outputDirectory,
      })
      return this.save({kind, output, id})
    }
    const output = await mergeExperimentOutputFiles({
      host: this.#host,
      outputs: [parseExperimentOutputFile(contents)],
      outputDirectory,
    })
    return this.save({kind, output, id})
  }

  async list(options: ListRunsOptions = {}): Promise<RunPage> {
    const {kind, outputId, limit, after} = ListRunsOptionsSchema.parse(options)
    let entries
    try {
      entries = await this.#host.fs.promises.readdir(path.join(this.directory, 'runs'))
    } catch (error) {
      if (!isFileSystemError(error, 'ENOENT')) {
        throw error
      }
      if (after !== undefined) {
        throw new Error(`Unknown run cursor: ${after}`, {cause: error})
      }
      return {runs: [], nextCursor: null}
    }
    const records = await mapConcurrent(
      entries.filter(name => name.endsWith('.json')),
      async name => {
        const id = RunIdSchema.parse(path.basename(name, '.json'))
        const record = await this.#readRecord(id)
        if (!record) {
          throw new Error(`Run disappeared while listing: ${id}`)
        }
        return record
      },
    )
    const filtered = records
      .filter(
        record =>
          (kind === undefined || record.kind === kind) && (outputId === undefined || record.outputId === outputId),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    const cursorIndex = after === undefined ? -1 : filtered.findIndex(record => record.id === after)
    if (after !== undefined && cursorIndex === -1) {
      throw new Error(`Unknown run cursor for these filters: ${after}`)
    }
    const runs = filtered.slice(cursorIndex + 1, cursorIndex + 1 + limit)
    const nextCursor = filtered.length > cursorIndex + 1 + limit ? runs[runs.length - 1].id : null
    return {runs, nextCursor}
  }

  async get(id: string): Promise<StoredRun | undefined> {
    const record = await this.#readRecord(RunIdSchema.parse(id))
    if (!record) {
      return undefined
    }
    const file = await this.#readOutput(record)
    const metadata = {
      id: file.id,
      capabilities: new Map(Object.entries(file.capabilities)),
      scenarios: new Map(Object.entries(file.scenarios)),
      treatments: new Map(Object.entries(file.treatments)),
    }
    if (record.kind === 'benchmark') {
      const benchmarkRecord = {...record, kind: 'benchmark' as const}
      const trials = await mapConcurrent(Object.entries(file.trials), async ([key, reference]) => {
        return [key, await this.#readTrial(benchmarkRecord, file, key, reference)] as const
      })
      return {
        ...benchmarkRecord,
        output: {...metadata, trials: new Map(trials)},
      }
    }
    const trials = await mapConcurrent(Object.entries(file.trials), async ([key, reference]) => {
      return [key, await this.#readTrial(record, file, key, reference)] as const
    })
    return {...record, kind: 'experiment', output: {...metadata, trials: new Map(trials)}}
  }

  async getTrial(id: string, trialId: string): Promise<BenchmarkTrialOutput | ExperimentTrialOutput | undefined> {
    const record = await this.#readRecord(RunIdSchema.parse(id))
    if (!record) {
      return undefined
    }
    const file = await this.#readOutput(record)
    if (!Object.hasOwn(file.trials, trialId)) {
      return undefined
    }
    return this.#readTrial(record, file, trialId, file.trials[trialId])
  }

  async #initialize(): Promise<void> {
    const parent = path.dirname(this.directory)
    const parentInfo = await this.#host.fs.promises.stat(parent)
    if (!parentInfo.isDirectory()) {
      throw new Error(`Storage parent must be a directory: ${parent}`)
    }
    await this.#host.fs.promises.mkdir(this.directory, {recursive: true})
    await this.#host.fs.promises.mkdir(path.join(this.directory, 'objects'), {recursive: true})
    await this.#host.fs.promises.mkdir(path.join(this.directory, 'runs'), {recursive: true})
    await syncDirectory(this.#host, this.directory)
    await syncDirectory(this.#host, parent)
  }

  #recordPath(id: string): string {
    return path.join(this.directory, 'runs', `${id}.json`)
  }

  async #writeObject(hash: string, contents: string): Promise<void> {
    const filepath = path.join(this.directory, 'objects', `${hash}.json`)
    try {
      await writeImmutableFile(this.#host, filepath, contents)
    } catch (error) {
      if (!isFileSystemError(error, 'EEXIST')) {
        throw error
      }
      // A concurrent writer may have published this object. Verify, never overwrite.
      await this.#readObject(hash)
      await syncDirectory(this.#host, path.dirname(filepath))
    }
  }

  async #readRecord(id: string): Promise<RunRecord | undefined> {
    const filepath = this.#recordPath(id)
    try {
      await this.#host.fs.promises.lstat(filepath)
    } catch (error) {
      if (isFileSystemError(error, 'ENOENT')) {
        return undefined
      }
      throw error
    }
    await resolveTrialArtifactsPath(this.#host, this.directory, `runs/${id}.json`)
    const record = parseRunRecord(JSON.parse(await this.#host.fs.promises.readFile(filepath, 'utf8')))
    if (record.id !== id) {
      throw new Error(`Run record ID does not match filename: ${id}`)
    }
    return record
  }

  async #readObject(hash: string): Promise<unknown> {
    DigestSchema.parse(hash)
    const filepath = await resolveTrialArtifactsPath(this.#host, this.directory, `objects/${hash}.json`)
    const contents = await this.#host.fs.promises.readFile(filepath, 'utf8')
    if (digest(contents) !== hash) {
      throw new Error(`Storage object checksum mismatch: ${hash}`)
    }
    return JSON.parse(contents)
  }

  async #readOutput(record: RunRecord): Promise<BenchmarkOutputFile | ExperimentOutputFile> {
    const contents = await this.#readObject(record.outputDigest)
    const file = record.kind === 'benchmark' ? parseBenchmarkOutputFile(contents) : parseExperimentOutputFile(contents)
    if (file.id !== record.outputId || Object.keys(file.trials).length !== record.trialCount) {
      throw new Error(`Run metadata does not match output: ${record.id}`)
    }
    for (const reference of Object.values(file.trials)) {
      parseReference(reference)
    }
    return file
  }

  #readTrial(
    record: RunRecord & {kind: 'benchmark'},
    file: BenchmarkOutputFile | ExperimentOutputFile,
    key: string,
    reference: string,
  ): Promise<BenchmarkTrialOutput>
  #readTrial(
    record: RunRecord,
    file: BenchmarkOutputFile | ExperimentOutputFile,
    key: string,
    reference: string,
  ): Promise<BenchmarkTrialOutput | ExperimentTrialOutput>
  async #readTrial(
    record: RunRecord,
    file: BenchmarkOutputFile | ExperimentOutputFile,
    key: string,
    reference: string,
  ): Promise<BenchmarkTrialOutput | ExperimentTrialOutput> {
    const contents = await this.#readObject(parseReference(reference))
    const capabilities = new Map(Object.entries(file.capabilities))
    const trial =
      record.kind === 'benchmark'
        ? parseBenchmarkTrialOutput(contents, capabilities)
        : parseExperimentTrialOutput(contents, capabilities)
    assertTrialReferences(file, key, trial)
    return trial
  }
}

function createRunStore(options: RunStoreOptions): RunStore {
  return new RunStore(options)
}

export {createRunStore, parseRunRecord}
export type {
  RunStore,
  RunStoreOptions,
  RunRecord,
  RunKind,
  StoredRun,
  SaveRunOptions,
  ImportRunOptions,
  ListRunsOptions,
  RunPage,
}
