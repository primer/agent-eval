import {expect, test, vi} from 'vitest'
import {buildImageFromDockerfile, removeImage} from '../../docker'
import {getSandboxImageBuild, removeSandboxImageBuild} from './sandbox'

vi.mock('../../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../../docker')>()
  return {
    ...original,
    buildImageFromDockerfile: vi.fn<typeof original.buildImageFromDockerfile>(async (_dockerfile, options) => {
      return {tagName: options.t}
    }),
    removeImage: vi.fn<typeof original.removeImage>(async () => {}),
  }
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

test('rebuilds a sandbox image after it is removed', async () => {
  const image = await getSandboxImageBuild({baseImage: 'agent-eval/scenarios/removed:test'})
  await removeSandboxImageBuild({baseImage: 'agent-eval/scenarios/removed:test'})
  vi.mocked(buildImageFromDockerfile).mockClear()

  await expect(getSandboxImageBuild({baseImage: 'agent-eval/scenarios/removed:test'})).resolves.toEqual(image)

  expect(removeImage).toHaveBeenCalledExactlyOnceWith(image)
  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
})
