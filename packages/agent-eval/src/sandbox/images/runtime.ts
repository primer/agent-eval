import {createHash} from 'node:crypto'

const MISE_VERSION = 'v2026.12.3'

const SANDBOX_SYSTEM_SETUP = `RUN apt-get update \\
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates chromium curl ffmpeg git \\
    && rm -rf /var/lib/apt/lists/*
`
const SANDBOX_SYSTEM_LABEL = 'io.agent-eval.sandbox-system'
const SANDBOX_SYSTEM_VERSION = createHash('sha256').update(SANDBOX_SYSTEM_SETUP).digest('hex')

export {MISE_VERSION, SANDBOX_SYSTEM_SETUP, SANDBOX_SYSTEM_LABEL, SANDBOX_SYSTEM_VERSION}
