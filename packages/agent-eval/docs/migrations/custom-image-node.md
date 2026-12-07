# Provide a supported Node.js in custom images

Starting in 0.21.0, the `copilot-sdk` runner uses the `node` executable from
the scenario image instead of a private copy of the default image's Node.js.
Custom images used with that runner must provide Node.js
`^20.19.0 || >=22.12.0` on `PATH`. The default image and the `copilot-cli`
runner are unaffected.

Before (`0.20.x`):

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  image: 'node:18-slim',
})
```

After (`0.21.0`):

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  image: 'node:22-slim',
})
```

Apply the same change to images passed with `--docker-image`.

## Verification

- Run `docker run --rm <image> node --version` and confirm that it reports a
  supported version.
- Run `npx agent-eval scenario run <scenario> --runner copilot-sdk` and confirm
  that the trial completes without a runner startup error.
