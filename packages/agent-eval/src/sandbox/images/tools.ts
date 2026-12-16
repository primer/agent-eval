import fs from 'node:fs/promises'
import {Readable} from 'node:stream'
import tarStream from 'tar-stream'
import {buildImage, findImage, getImageReference, type ImageBuild} from '../../docker'
import {debug} from '../../logger'
import {AGENT_BROWSER_DIR, DEFAULT_DOCKER_IMAGE} from '../constants'

const COPILOT_CLI_VERSION = '1.0.117'
const AGENT_BROWSER_VERSION = '0.45.0'
const AGENT_BROWSER_SOURCE_COMMIT = 'f0a98351ec920bd826b22c98dacf8414f04b9832'
const AGENT_BROWSER_SOURCE_SHA256 = '79e611b28cecdaa934323cbd405ed4264345ce59fb4cd0f8335d73b34152b356'
const AGENT_BROWSER_LINUX_AMD64_SHA256 = '5eff2baaabb337ec728e4571ccfb228ad1fb6babce529fcaf7a6062fcdec6087'
const AGENT_BROWSER_LINUX_ARM64_SHA256 = 'dcdab91ae7ce8ee3bd6a189e3e5ce41b8f713e4b07c25cb18506b984960cd224'

const DOCKERFILE = `ARG BASE_IMAGE

FROM \${BASE_IMAGE}

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://mise.run -o /tmp/install-mise.sh \
    && MISE_VERSION=v2026.12.3 MISE_INSTALL_PATH=/usr/local/bin/mise sh /tmp/install-mise.sh \
    && rm /tmp/install-mise.sh

# Copilot CLI setup
ARG COPILOT_CLI_VERSION
RUN curl -fsSL https://gh.io/copilot-install -o /tmp/install-copilot.sh \
    && VERSION="\${COPILOT_CLI_VERSION}" \
       PREFIX=/opt/agent-eval/copilot \
       PATH="/opt/agent-eval/copilot/bin:$PATH" \
       bash /tmp/install-copilot.sh \
    && rm /tmp/install-copilot.sh

# Agent Browser setup
ARG AGENT_BROWSER_VERSION
ARG AGENT_BROWSER_SOURCE_COMMIT
ARG AGENT_BROWSER_SOURCE_SHA256
ARG AGENT_BROWSER_LINUX_AMD64_SHA256
ARG AGENT_BROWSER_LINUX_ARM64_SHA256
RUN set -eu; \
    mkdir -p ${AGENT_BROWSER_DIR}/bin; \
    cd ${AGENT_BROWSER_DIR}; \
    mise install "github:vercel-labs/agent-browser[asset_pattern=agent-browser-linux-{{ arch() }},format=raw,bin=agent-browser,platform_linux_x64_checksum=sha256:\${AGENT_BROWSER_LINUX_AMD64_SHA256},platform_linux_arm64_checksum=sha256:\${AGENT_BROWSER_LINUX_ARM64_SHA256}]@\${AGENT_BROWSER_VERSION}"; \
    agent_browser_install="$(mise where "github:vercel-labs/agent-browser@\${AGENT_BROWSER_VERSION}")"; \
    install -m 0755 "$agent_browser_install/agent-browser" ${AGENT_BROWSER_DIR}/bin/agent-browser; \
    curl -fsSL "https://github.com/vercel-labs/agent-browser/archive/\${AGENT_BROWSER_SOURCE_COMMIT}.tar.gz" -o .source.tar.gz; \
    printf '%s  %s\\n' "\${AGENT_BROWSER_SOURCE_SHA256}" .source.tar.gz | sha256sum -c -; \
    tar -xzf .source.tar.gz --strip-components=1 \
      "agent-browser-\${AGENT_BROWSER_SOURCE_COMMIT}/skill-data" \
      "agent-browser-\${AGENT_BROWSER_SOURCE_COMMIT}/skills/agent-browser/SKILL.md"; \
    rm .source.tar.gz

# Copilot SDK setup
COPY sdk-runner.cjs /opt/agent-eval/sdk-runner/run.cjs
`

const buildargs = {
  AGENT_BROWSER_LINUX_AMD64_SHA256,
  AGENT_BROWSER_LINUX_ARM64_SHA256,
  AGENT_BROWSER_SOURCE_COMMIT,
  AGENT_BROWSER_SOURCE_SHA256,
  AGENT_BROWSER_VERSION,
  BASE_IMAGE: DEFAULT_DOCKER_IMAGE,
  COPILOT_CLI_VERSION,
}

type ToolsImageSource = {
  reference: string
  files: Readonly<Record<string, Buffer>>
}

let source: Promise<ToolsImageSource> | null = null

function getToolsImageSource(): Promise<ToolsImageSource> {
  if (source === null) {
    source = readToolsImageSource()
    source.catch(() => {
      source = null
    })
  }

  return source
}

async function readToolsImageSource(): Promise<ToolsImageSource> {
  const files = {
    'sdk-runner.cjs': await fs.readFile(new URL('../../../dist/sandbox/copilot-sdk-runner.cjs', import.meta.url)),
  }
  const reference = getImageReference({
    name: 'agent-eval/tools',
    dockerfile: DOCKERFILE,
    buildargs,
    files,
  })

  return {
    reference,
    files,
  }
}

/**
 * Returns the content-addressed reference of the tools image without building
 * it.
 */
async function getToolsImageReference(): Promise<string> {
  const {reference} = await getToolsImageSource()
  return reference
}

async function buildToolsImage(): Promise<ImageBuild> {
  const {reference, files} = await getToolsImageSource()
  const existing = await findImage(reference)
  if (existing !== null) {
    debug('Using existing tools image: %s', reference)
    return existing
  }

  const context = tarStream.pack()
  context.entry({name: 'Dockerfile'}, DOCKERFILE)

  for (const [path, content] of Object.entries(files)) {
    context.entry({name: path}, content)
  }

  context.finalize()

  return await buildImage(Readable.from(context, {objectMode: false}), {
    buildargs,
    dockerfile: 'Dockerfile',
    t: reference,
  })
}

let image: Promise<ImageBuild> | null = null

function getToolsImageBuild(): Promise<ImageBuild> {
  if (image === null) {
    image = buildToolsImage()
    image.catch(() => {
      image = null
    })
  }

  return image
}

export {getToolsImageBuild, getToolsImageReference}
