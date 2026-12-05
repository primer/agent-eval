import {beforeEach, expect, test, vi} from 'vitest'
import {buildImageFromDockerfile, inspectLocalImage} from '../../docker'
import {SANDBOX_SYSTEM_LABEL, SANDBOX_SYSTEM_VERSION} from './runtime'
import {getSandboxImageBuild} from './sandbox'

vi.mock('../../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../../docker')>()
  return {
    ...original,
    buildImageFromDockerfile: vi.fn<typeof original.buildImageFromDockerfile>(async (_dockerfile, options) => {
      return {tagName: options.t}
    }),
    inspectLocalImage: vi.fn<typeof original.inspectLocalImage>(),
  }
})

beforeEach(() => {
  vi.clearAllMocks()
})

vi.mock('./tools', () => {
  return {
    getToolsImageBuild: vi.fn(async () => {
      return {tagName: 'agent-eval/tools:test'}
    }),
  }
})

test('augments custom images with walkthrough tools, mise, a writable workspace, and the npm executable path', async () => {
  await getSandboxImageBuild({baseImage: 'node:26-slim'})

  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
  const [dockerfile, options] = vi.mocked(buildImageFromDockerfile).mock.calls[0]!
  expect(options.buildargs).toEqual({
    BASE_IMAGE: 'node:26-slim',
    TOOLS_IMAGE: 'agent-eval/tools:test',
  })
  expect(dockerfile).toMatch(/apt-get install[^\n]*\bchromium\b/)
  expect(dockerfile).toMatch(/apt-get install[^\n]*\bcurl\b/)
  expect(dockerfile).toMatch(/apt-get install[^\n]*\bffmpeg\b/)
  expect(dockerfile).toMatch(/apt-get install[^\n]*\bgit\b/)
  expect(dockerfile).toContain('COPY --from=tools /opt/agent-eval /opt/agent-eval')
  expect(dockerfile).not.toContain('/opt/agent-eval/agent-browser')
  expect(dockerfile).toMatch(/chown -R node:node\s*\\\n\s*\/home\/sandbox/)
  expect(dockerfile).toContain('https://mise.run')
  expect(dockerfile).toContain('MISE_VERSION=v2026.12.3')
  expect(dockerfile).toContain('MISE_INSTALL_PATH=/usr/local/bin/mise')
  expect(dockerfile).toContain('idiomatic_version_file_enable_tools = ["npm", "pnpm", "yarn"]')
  expect(dockerfile).toContain('ENV MISE_BACKENDS_PNPM="aqua:pnpm/pnpm"')
  expect(dockerfile).not.toContain('npm install --global corepack')
  expect(dockerfile).toContain('npm config set prefix /home/node/.npm-global')
  expect(dockerfile).toContain('ENV PATH="/home/node/.npm-global/bin:${PATH}"')
})

test('shares the sandbox build and skips system installs for a prepared base', async () => {
  vi.mocked(inspectLocalImage)
    .mockResolvedValueOnce({
      id: 'sha256:prepared',
      labels: {[SANDBOX_SYSTEM_LABEL]: SANDBOX_SYSTEM_VERSION},
    })
    .mockResolvedValueOnce({
      id: 'sha256:prepared',
      labels: {[SANDBOX_SYSTEM_LABEL]: SANDBOX_SYSTEM_VERSION},
    })
  const [first, second] = await Promise.all([
    getSandboxImageBuild({baseImage: 'fixture:prepared'}),
    getSandboxImageBuild({baseImage: 'fixture:prepared'}),
  ])

  expect(first).toEqual(second)
  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
  const [dockerfile] = vi.mocked(buildImageFromDockerfile).mock.calls[0]!
  expect(dockerfile).not.toContain('apt-get')
  expect(dockerfile).not.toContain('https://mise.run')
  expect(dockerfile).toContain('COPY --from=tools /usr/local/bin/mise /usr/local/bin/mise')
  expect(dockerfile).toContain('COPY --from=tools /opt/agent-eval /opt/agent-eval')
})
