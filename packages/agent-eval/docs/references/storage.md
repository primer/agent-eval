# Run storage

**Use when:** keeping benchmark or experiment history, finding runs from Node,
or reading versioned trial output without loading an entire evaluation.

## Save and read runs

The `@primer/agent-eval/storage` Node entrypoint provides a local filesystem
store. It requires the package's supported Node version and a filesystem with
hard links and file/directory `fsync` support (for example, a local Linux
filesystem). It is not a database service or an object-storage client.

```ts
import {createRunStore} from '@primer/agent-eval/storage'

const store = createRunStore({directory: './run-history'})
const record = await store.import({
  kind: 'benchmark',
  outputPath: './results/baseline-01/output.json',
})

const page = await store.list({kind: 'benchmark', outputId: record.outputId, limit: 20})
const run = await store.get(record.id)
const trial = await store.getTrial(record.id, 'saved-trial-id')

if (run?.kind === 'benchmark') {
  // Benchmark trials retain their required capabilityId.
  console.log(run.output.capabilities, run.output.trials)
}

if (page.nextCursor !== null) {
  const nextPage = await store.list({
    kind: 'benchmark',
    outputId: record.outputId,
    limit: 20,
    after: page.nextCursor,
  })
  console.log(nextPage.runs)
}
```

Relative paths resolve against the process working directory; absolute paths
are also accepted. The storage directory's parent must already exist; save
creates the store and its internal directories and flushes their parent entries.
Import reads a single manifest and its referenced trial
files using the result-bundle containment rules. It accepts unversioned legacy
bundles as well as version 1. It does not merge shards; merge them first or
import each shard as a separate run.

`store.save({kind: 'benchmark', output})` and
`store.save({kind: 'experiment', output})` accept the corresponding in-memory
outputs with Maps. Both save and import return a `RunRecord` containing a fresh
UUID run `id`, `kind`, source `outputId`, ISO `createdAt`, `trialCount`,
`outputDigest`, and `schemaVersion`. The source output ID identifies the
benchmark/experiment, not a particular execution.

An optional `id` on save/import accepts a caller-owned UUID. Existing run IDs
are never overwritten: a collision rejects with `EEXIST`, including concurrent
writers. Retain the ID when recovering from an uncertain write result; inspect
it with `get` before deciding whether to retry.

| Operation         | Result                                                                                              |
| :---------------- | :-------------------------------------------------------------------------------------------------- |
| `save` / `import` | A committed run record; rejects invalid output or failed persistence                                |
| `list`            | `{runs, nextCursor}`; newest first, with run ID breaking timestamp ties                             |
| `get`             | A discriminated benchmark/experiment run with fully loaded output, or `undefined` for a missing run |
| `getTrial`        | One parsed trial, or `undefined` for a missing run or trial                                         |

List filters are optional `kind` and `outputId`. The default page size is 50;
`limit` must be an integer from 1 to 1000. Pass the previous page's `nextCursor`
as `after` with the same filters. Unknown cursors reject. New runs can appear
between requests; pagination is not a transaction spanning multiple calls.
Listing scans only small run records, not output or trial objects. It is linear
in the number of stored runs; large deployments may eventually need a separate
index. Reads and writes use at most eight concurrent operations per call.

Corrupt records, unsupported versions, missing referenced files, and checksum
failures reject rather than becoming empty results. A missing store lists as
empty without creating directories. `getTrial` does not read unrelated trial
objects.

## CLI

Benchmark and experiment `run`, `plan run`, and `merge` accept `--store-dir`.
Omitting it preserves the existing output-directory workflow:

```sh
npx agent-eval benchmark run baseline --output-dir ./results/baseline-01 --store-dir ./run-history
npx agent-eval experiment merge --output-dir ./results/comparison-01 --store-dir ./run-history
```

The CLI first writes the existing `output.json` bundle, then saves its snapshot.
A storage failure rejects the command even if the bundle was written; merge
does not delete shard manifests until storage succeeds. Neither storage nor
import executes agents or needs a token. Evaluation commands still do.

## Ownership and durability

The store owns JSON snapshots only. Workspace files, videos, Copilot traces,
and other binary evidence remain in their original artifact directories.
Keep those directories when archiving evidence. JSON snapshots remain readable
after the original manifest/trial JSON is removed, but embedded artifact paths
are preserved, not rewritten or copied.

```text
run-history/
  runs/<run-uuid>.json
  objects/<sha256>.json
```

Trial JSON and output manifests are compact, content-addressed objects.
Identical serialized objects are shared between runs. Each object is flushed,
closed, and published with an exclusive hard link; the containing directory is
flushed as well. The small run record is published last, making discovery the
commit point. Readers cannot observe partially written runs. Concurrent
processes need no shared lock or mutable central index.

Checksums detect accidental changes, not malicious tampering. Use a trusted,
access-controlled storage directory. JSON files are created with mode `0600`.
Do not modify committed files in place.

Failed writes reject and remove their temporary files during normal exception
cleanup. A process crash can leave `.pending-*` files or unreferenced objects;
neither is discoverable as a run. No automatic deletion/garbage collection is
provided. A failure after the exclusive link (for example, directory `fsync`)
can leave a complete visible run despite a rejected save; inspect the supplied
run ID before retrying. Durability ultimately depends on the filesystem and
hardware honoring flushes. Back up the whole store, not just `runs/`.

## Format evolution

Run records, benchmark/experiment manifests, and their trial JSON each carry an
independent integer `schemaVersion`. Version 1 is currently supported.
Unversioned historical output/trial JSON is normalized to version 1, including
existing defaults such as the CLI runner. Run records have no unversioned
historical format and require their version explicitly.

Use `parseBenchmarkOutputFile`, `parseExperimentOutputFile`,
`parseBenchmarkTrialOutput`, and `parseExperimentTrialOutput` to ingest unknown
JSON. Trial parsers also take the manifest's capability Map. `parseRunRecord`
parses discovery records. Parsers return supported typed values and reject
unknown future versions instead of silently stripping a version marker.

Future format changes can add version-specific parsers and explicit conversions
at these ingestion boundaries without changing the storage commit protocol.
Existing objects are immutable; migrations should read an old snapshot and
publish a new run rather than rewriting historical objects.
