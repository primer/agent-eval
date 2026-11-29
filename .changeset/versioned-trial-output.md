---
'@primer/agent-eval': minor
---

Version benchmark and experiment manifests and trial JSON with `schemaVersion: 1`. Add version-aware manifest parsing helpers; historical unversioned JSON remains supported and unsupported versions reject. Hand-built parsed trial values must include the version field. See `docs/migrations/versioned-output.md` in the installed package for before/after usage.
