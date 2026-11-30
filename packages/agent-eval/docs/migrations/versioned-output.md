# Versioned output parsing

Version 0.19.0 adds `schemaVersion: 1` to benchmark/experiment manifests and
trial JSON. Parsed trial types now include this required field. Historical
unversioned JSON is still accepted and normalized to version 1; explicitly
unsupported versions reject. Scenario output is unchanged.

Prefer parsing unknown JSON through the version-aware helpers.

## Before: 0.18.x

```ts
import {BenchmarkOutputFileSchema} from '@primer/agent-eval'

const manifest = BenchmarkOutputFileSchema.parse(JSON.parse(contents))
```

## After: 0.19.0

```ts
import {parseBenchmarkOutputFile} from '@primer/agent-eval'

const manifest = parseBenchmarkOutputFile(JSON.parse(contents))
console.log(manifest.schemaVersion) // 1, including historical unversioned input
```

Existing schemas remain exported and enforce the same version policy.
`parseExperimentOutputFile` handles experiment manifests. Existing trial
parsers normalize versions too; hand-built `BenchmarkTrialOutput` and
`ExperimentTrialOutput` values must include `schemaVersion: 1`.

Verify by parsing a historical bundle and checking version 1 and its trial
IDs. A deliberately unsupported version must reject. For persistent history,
the additive [storage API](../references/storage.md) can import a bundle
without changing the original files.
