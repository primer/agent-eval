import {
  buildImageFromDockerfile,
  findImage,
  getImageId,
  getImageLabels,
  getImageReference,
  getImageTag,
  pullImage,
  removeImage,
  type ImageBuild,
} from '../../docker'
import {debug, info} from '../../logger'
import {getToolsImageBuild, getToolsImageReference} from './tools'

/**
 * Identifies images built from a shared sandbox base. The value is the base
 * image reference, so outdated bases are not mistaken for the current one.
 */
const SANDBOX_BASE_LABEL = 'dev.primer.agent-eval.sandbox-base'

/**
 * The ID of the image that a sandbox base was built from, so that a base image
 * rebuilt under the same tag is detected.
 */
const SANDBOX_PARENT_LABEL = 'dev.primer.agent-eval.sandbox-parent'

const SANDBOX_INSTRUCTIONS = `COPY --from=tools /opt/agent-eval /opt/agent-eval

USER root

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates chromium curl ffmpeg git \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://mise.run -o /tmp/install-mise.sh \
    && MISE_VERSION=v2026.12.3 MISE_INSTALL_PATH=/usr/local/bin/mise sh /tmp/install-mise.sh \
    && rm /tmp/install-mise.sh

RUN mkdir -p /etc/mise \
    && printf '%s\\n' '[settings]' 'idiomatic_version_file_enable_tools = ["npm", "pnpm", "yarn"]' > /etc/mise/config.toml

RUN mkdir -p \\
    /home/sandbox/workspace \\
    /home/node/.copilot/agents \\
    /home/node/.agents/skills \\
  && chown -R node:node \\
    /home/sandbox \\
    /home/node/.copilot \\
    /home/node/.agents

USER node

RUN mkdir -p /home/node/.npm-global \
  && npm config set prefix /home/node/.npm-global

RUN printf '%s\\n' '{"mcpServers":{}}' > /home/node/.copilot/mcp-config.json

ENV PATH="/home/node/.npm-global/bin:\${PATH}"
ENV MISE_BACKENDS_PNPM="aqua:pnpm/pnpm"
ENV MISE_SYSTEM_CONFIG_FILE="/etc/mise/config.toml"

WORKDIR /home/sandbox/workspace

CMD ["sleep", "infinity"]
`

const PREAMBLE = `ARG BASE_IMAGE
ARG TOOLS_IMAGE

FROM \${TOOLS_IMAGE} AS tools
FROM \${BASE_IMAGE}
`

const BASE_DOCKERFILE = `${PREAMBLE}
${SANDBOX_INSTRUCTIONS}
ARG SANDBOX_BASE_IMAGE
ARG SANDBOX_PARENT_IMAGE
LABEL ${SANDBOX_BASE_LABEL}="\${SANDBOX_BASE_IMAGE}"
LABEL ${SANDBOX_PARENT_LABEL}="\${SANDBOX_PARENT_IMAGE}"
`

const FALLBACK_DOCKERFILE = `${PREAMBLE}
${SANDBOX_INSTRUCTIONS}`

const SANDBOX_IMAGE: unique symbol = Symbol('SANDBOX_IMAGE')

/**
 * An image with agent-eval tools, sandbox users, and configuration that can
 * be used directly as a sandbox container.
 */
type SandboxImage = ImageBuild & {
  readonly [SANDBOX_IMAGE]: true
}

function toSandboxImage(image: ImageBuild): SandboxImage {
  return {
    tagName: image.tagName,
    [SANDBOX_IMAGE]: true,
  }
}

const images: Map<string, Promise<SandboxImage>> = new Map()

function buildOnce(reference: string, build: () => Promise<SandboxImage>): Promise<SandboxImage> {
  const pending = images.get(reference)
  if (pending) {
    return pending
  }

  const promise = build()
  images.set(reference, promise)
  promise.catch(() => {
    images.delete(reference)
  })

  return promise
}

type GetSandboxBaseImageOptions = {
  baseImage: string
}

/**
 * Builds the shared sandbox base for a Node.js image once per process.
 */
async function getSandboxBaseImage({baseImage}: GetSandboxBaseImageOptions): Promise<SandboxImage> {
  const buildargs = {
    BASE_IMAGE: baseImage,
    TOOLS_IMAGE: await getToolsImageReference(),
  }
  const reference = getImageReference({
    name: 'agent-eval/sandbox-base',
    dockerfile: BASE_DOCKERFILE,
    buildargs,
  })

  return buildOnce(reference, async () => {
    // The reference hashes the base image name, not its contents, so an
    // existing image is reused only if it was built from the local base image
    const existing = await findImage(reference)
    if (existing !== null) {
      const parentId = await getImageId(baseImage)
      const labels = await getImageLabels(existing)
      if (parentId === null || labels[SANDBOX_PARENT_LABEL] === parentId) {
        info('Using existing sandbox base image: %s', reference)
        return toSandboxImage(existing)
      }
      info('Rebuilding sandbox base image %s because %s changed', reference, baseImage)
    }

    await getToolsImageBuild()
    const parentId = (await getImageId(baseImage)) ?? (await pullImage(baseImage))
    info('Building sandbox base image: %s', reference)
    const image = await buildImageFromDockerfile(BASE_DOCKERFILE, {
      buildargs: {
        ...buildargs,
        SANDBOX_BASE_IMAGE: reference,
        SANDBOX_PARENT_IMAGE: parentId,
      },
      t: reference,
    })
    return toSandboxImage(image)
  })
}

type GetSandboxImageOptions = {
  image: ImageBuild
  runLabels?: Record<string, string>
  /**
   * The sandbox base that `image` may be built from. Omit it when `image` does
   * not use a sandbox base.
   */
  base?: SandboxImage
  /**
   * The image name for the sandbox layers added on top of `image`. Uses the
   * name of `image` so that cleanup for `image` also finds them.
   */
  name: string
}

/**
 * Uses `image` directly when it was built from `base`. Otherwise, adds the
 * sandbox layers on top of `image`.
 */
async function getSandboxImage({image, base, name, runLabels}: GetSandboxImageOptions): Promise<SandboxImage> {
  if (base !== undefined) {
    const labels = await getImageLabels(image)
    if (labels[SANDBOX_BASE_LABEL] === base.tagName) {
      debug('Image %s is built from sandbox base %s', image.tagName, base.tagName)
      return toSandboxImage(image)
    }
  }

  const toolsImage = await getToolsImageBuild()
  const buildargs = {
    BASE_IMAGE: image.tagName,
    TOOLS_IMAGE: toolsImage.tagName,
  }
  const reference = `${name}:sandbox-${getImageTag({
    dockerfile: FALLBACK_DOCKERFILE,
    buildargs,
  })}`
  return buildOnce(reference, async () => {
    info('Adding sandbox layers to %s. Build from AGENT_EVAL_BASE_IMAGE to share them across scenarios', image.tagName)
    const sandboxImage = await buildImageFromDockerfile(FALLBACK_DOCKERFILE, {
      buildargs,
      t: reference,
      ...(runLabels === undefined ? {} : {labels: runLabels}),
    })
    return toSandboxImage(sandboxImage)
  })
}

/**
 * Removes a sandbox image built by `getSandboxImage` so that later calls build
 * it again instead of returning a removed image.
 */
async function removeSandboxImage(image: SandboxImage): Promise<void> {
  images.delete(image.tagName)
  await removeImage(image)
}

export {SANDBOX_BASE_LABEL, getSandboxBaseImage, getSandboxImage, removeSandboxImage}
export type {SandboxImage}
