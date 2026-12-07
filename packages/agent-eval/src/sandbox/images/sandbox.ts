import {getImageReference, buildImageFromDockerfile, removeImage, type ImageBuild} from '../../docker'
import {getToolsImageBuild} from './tools'

const DOCKERFILE = `ARG BASE_IMAGE
ARG TOOLS_IMAGE

FROM \${TOOLS_IMAGE} AS tools
FROM \${BASE_IMAGE} AS base

COPY --from=tools /opt/agent-eval /opt/agent-eval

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

FROM base AS sandbox

WORKDIR /home/sandbox/workspace

CMD ["sleep", "infinity"]
`

type GetSandboxImageBuildOptions = {
  baseImage: string
}

const images: Map<string, ImageBuild> = new Map()
const imagesByBaseImage: Map<string, ImageBuild> = new Map()

async function getSandboxImageBuild({baseImage}: GetSandboxImageBuildOptions): Promise<ImageBuild> {
  const toolsImage = await getToolsImageBuild()
  const buildargs = {
    BASE_IMAGE: baseImage,
    TOOLS_IMAGE: toolsImage.tagName,
  }
  const reference = getImageReference({
    name: 'agent-eval/sandbox',
    dockerfile: DOCKERFILE,
    buildargs,
  })

  if (images.has(reference)) {
    return images.get(reference)!
  }

  const image = await buildImageFromDockerfile(DOCKERFILE, {
    buildargs,
    t: reference,
  })

  images.set(reference, image)
  imagesByBaseImage.set(baseImage, image)

  return image
}

/**
 * Removes the sandbox image built from `baseImage` in this process, if any, so
 * that later calls build it again instead of returning a removed image.
 */
async function removeSandboxImageBuild({baseImage}: GetSandboxImageBuildOptions): Promise<void> {
  const image = imagesByBaseImage.get(baseImage)
  if (!image) {
    return
  }

  imagesByBaseImage.delete(baseImage)
  images.delete(image.tagName)

  await removeImage(image)
}

export {getSandboxImageBuild, removeSandboxImageBuild}
