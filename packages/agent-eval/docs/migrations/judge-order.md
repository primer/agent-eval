# Prepare judge evidence before checks

Starting in 0.25.0, configured judges run before checks. Judges cannot inspect
files produced by checks. Instead, have the judge inspect the agent's output
directly, or arrange the evidence before judging.

Before (`0.24.x`):

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Implement search.',
  checks: [
    {
      name: 'snapshot',
      async run({sandbox}) {
        await sandbox.writeFile('search-snapshot.txt', await sandbox.readFile('src/search.ts'))
        return {outcomes: []}
      },
    },
  ],
  judges: [
    {
      name: 'Search',
      instructions: 'Inspect search-snapshot.txt for clarity.',
      scores: [{value: 1, description: 'Clear'}],
    },
  ],
})
```

After (`0.25.0`):

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Implement search.',
  judges: [
    {
      name: 'Search',
      instructions: 'Inspect src/search.ts for clarity.',
      scores: [{value: 1, description: 'Clear'}],
    },
  ],
})
```

## Verification

Run `npx agent-eval scenario run <scenario>` and confirm the judge result is
based on evidence available before checks.
