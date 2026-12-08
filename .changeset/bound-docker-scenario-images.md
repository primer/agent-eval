---
'@primer/agent-eval': minor
---

Limit how many Docker scenario images are retained during runs to reduce disk usage. The cache defaults to container concurrency plus one; use `--scenario-image-cache-size` to override it.
