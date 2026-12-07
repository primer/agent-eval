---
'@primer/agent-eval': patch
---

Remove each scenario's images after its last trial finishes so that evaluation runs no longer fill the disk as they progress through scenarios. Runs that share a Docker daemon keep each other's images.
