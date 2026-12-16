import {afterEach, expect, test, vi} from 'vitest'
import {buildImageFromDockerfile, findImage, getImageId, getImageLabels, pullImage, removeImage} from '../../docker'
import {getToolsImageBuild} from './tools'
import {getSandboxBaseImage, getSandboxImage, removeSandboxImage, SANDBOX_BASE_LABEL} from './sandbox'

vi.mock('../../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../../docker')>()
  return {
    ...original,
    buildImageFromDockerfile: vi.fn<typeof original.buildImageFromDockerfile>(async (_dockerfile, options) => {
      return {tagName: options.t}
    }),
    findImage: vi.fn<typeof original.findImage>(async () => {
      return null
    }),
    getImageId: vi.fn<typeof original.getImageId>(async () => {
      return 'sha256:parent'
    }),
    pullImage: vi.fn<typeof original.pullImage>(async () => {
      return 'sha256:pulled'
    }),
    getImageLabels: vi.fn<typeof original.getImageLabels>(async () => {
      return {}
    }),
    removeImage: vi.fn<typeof original.removeImage>(async () => {}),
  }
})

vi.mock('./tools', () => {
  return {
    getToolsImageBuild: vi.fn(async () => {
      return {tagName: 'agent-eval/tools:test'}
    }),
    getToolsImageReference: vi.fn(async () => {
      return 'agent-eval/tools:test'
    }),
  }
})

afterEach(() => {
  vi.resetAllMocks()
})

test('builds a labeled sandbox base once with walkthrough tools, mise, a writable workspace, and the npm executable path', async () => {
  const [base, repeated] = await Promise.all([
    getSandboxBaseImage({baseImage: 'node:26-slim'}),
    getSandboxBaseImage({baseImage: 'node:26-slim'}),
  ])

  expect(repeated).toBe(base)
  expect(base.tagName).toMatch(/^agent-eval\/sandbox-base:[a-f0-9]{16}$/)
  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
  const [dockerfile, options] = vi.mocked(buildImageFromDockerfile).mock.calls[0]!
  expect(options.nocache).toBeUndefined()
  expect(options.buildargs).toEqual({
    BASE_IMAGE: 'node:26-slim',
    SANDBOX_BASE_IMAGE: base.tagName,
    SANDBOX_PARENT_IMAGE: 'sha256:parent',
    TOOLS_IMAGE: 'agent-eval/tools:test',
  })
  expect(dockerfile).toContain(`LABEL ${SANDBOX_BASE_LABEL}="\${SANDBOX_BASE_IMAGE}"`)
  expect(dockerfile).toContain('LABEL dev.primer.agent-eval.sandbox-parent="${SANDBOX_PARENT_IMAGE}"')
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
  expect(dockerfile).toContain('WORKDIR /home/sandbox/workspace')
})

test.each<{name: string; baseImage: string; parentId: string | null}>([
  {name: 'is not available locally', baseImage: 'node:prebuilt-missing', parentId: null},
  {name: 'is unchanged', baseImage: 'node:prebuilt-unchanged', parentId: 'sha256:parent'},
])('uses an existing sandbox base image without building when the base image $name', async ({baseImage, parentId}) => {
  vi.mocked(findImage).mockImplementationOnce(async tagName => {
    return {tagName}
  })
  vi.mocked(getImageId).mockResolvedValueOnce(parentId)
  vi.mocked(getImageLabels).mockResolvedValueOnce({'dev.primer.agent-eval.sandbox-parent': 'sha256:parent'})

  const base = await getSandboxBaseImage({baseImage})

  expect(base.tagName).toMatch(/^agent-eval\/sandbox-base:[a-f0-9]{16}$/)
  expect(buildImageFromDockerfile).not.toHaveBeenCalled()
  expect(getToolsImageBuild).not.toHaveBeenCalled()
})

test('rebuilds an existing sandbox base image when its base image is rebuilt under the same tag', async () => {
  vi.mocked(findImage).mockImplementationOnce(async tagName => {
    return {tagName}
  })
  // A configuration-only rebuild changes the image ID without changing layers
  vi.mocked(getImageId).mockResolvedValueOnce('sha256:rebuilt').mockResolvedValueOnce('sha256:rebuilt')
  vi.mocked(getImageLabels).mockResolvedValueOnce({'dev.primer.agent-eval.sandbox-parent': 'sha256:parent'})

  const base = await getSandboxBaseImage({baseImage: 'local-node:dev'})

  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
  const [, options] = vi.mocked(buildImageFromDockerfile).mock.calls[0]!
  expect(options.t).toBe(base.tagName)
  expect(options.buildargs).toMatchObject({SANDBOX_PARENT_IMAGE: 'sha256:rebuilt'})
})

test('pulls a missing base image to record its ID before building the sandbox base', async () => {
  vi.mocked(getImageId).mockResolvedValueOnce(null)

  await getSandboxBaseImage({baseImage: 'node:pulled-slim'})

  expect(pullImage).toHaveBeenCalledExactlyOnceWith('node:pulled-slim')
  const [, options] = vi.mocked(buildImageFromDockerfile).mock.calls[0]!
  expect(options.buildargs).toMatchObject({SANDBOX_PARENT_IMAGE: 'sha256:pulled'})
})

test('uses an image built from the sandbox base without adding sandbox layers', async () => {
  const base = await getSandboxBaseImage({baseImage: 'node:24-slim'})
  vi.mocked(buildImageFromDockerfile).mockClear()
  vi.mocked(getImageLabels).mockResolvedValueOnce({[SANDBOX_BASE_LABEL]: base.tagName})

  const image = await getSandboxImage({
    image: {tagName: 'agent-eval/scenarios/example:test'},
    base,
    name: 'agent-eval/scenarios/example',
  })

  expect(image.tagName).toBe('agent-eval/scenarios/example:test')
  expect(buildImageFromDockerfile).not.toHaveBeenCalled()
})

test.each<{name: string; tagName: string; labels: Record<string, string>}>([
  {name: 'no sandbox base label', tagName: 'agent-eval/scenarios/unlabeled:test', labels: {}},
  {
    name: 'a different sandbox base label',
    tagName: 'agent-eval/scenarios/outdated:test',
    labels: {[SANDBOX_BASE_LABEL]: 'agent-eval/sandbox-base:outdated'},
  },
])('adds sandbox layers to an image with $name', async ({tagName, labels}) => {
  const base = await getSandboxBaseImage({baseImage: 'node:24-slim'})
  vi.mocked(buildImageFromDockerfile).mockClear()
  vi.mocked(getImageLabels).mockResolvedValueOnce(labels)

  const name = tagName.slice(0, tagName.indexOf(':'))
  const image = await getSandboxImage({image: {tagName}, base, name})

  expect(image.tagName).toMatch(new RegExp(`^${name}:sandbox-[a-f0-9]{16}$`))
  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
  const [dockerfile, options] = vi.mocked(buildImageFromDockerfile).mock.calls[0]!
  expect(options.buildargs).toEqual({
    BASE_IMAGE: tagName,
    TOOLS_IMAGE: 'agent-eval/tools:test',
  })
  expect(dockerfile).toContain('COPY --from=tools /opt/agent-eval /opt/agent-eval')
  expect(dockerfile).not.toContain(SANDBOX_BASE_LABEL)
})

test('rebuilds a sandbox image after it is removed', async () => {
  const options = {
    image: {tagName: 'agent-eval/scenarios/removed:test'},
    base: await getSandboxBaseImage({baseImage: 'node:24-slim'}),
    name: 'agent-eval/scenarios/removed',
  }
  const image = await getSandboxImage(options)
  await removeSandboxImage(image)
  vi.mocked(buildImageFromDockerfile).mockClear()

  await expect(getSandboxImage(options)).resolves.toEqual(image)

  expect(removeImage).toHaveBeenCalledExactlyOnceWith(image)
  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
})

test('adds sandbox layers without checking labels when the image does not use a sandbox base', async () => {
  const image = await getSandboxImage({
    image: {tagName: 'agent-eval/scenarios/legacy:test'},
    name: 'agent-eval/scenarios/legacy',
  })

  expect(image.tagName).toMatch(/^agent-eval\/scenarios\/legacy:sandbox-[a-f0-9]{16}$/)
  expect(getImageLabels).not.toHaveBeenCalled()
  expect(buildImageFromDockerfile).toHaveBeenCalledOnce()
})

test('labels fallback sandbox images with their owning run', async () => {
  const runLabels = {'dev.primer.agent-eval.run': 'run-1'}

  await getSandboxImage({
    image: {tagName: 'agent-eval/scenarios/run-owned:test'},
    name: 'agent-eval/scenarios/run-owned',
    runLabels,
  })

  expect(buildImageFromDockerfile).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      labels: runLabels,
    }),
  )
})

test('builds the sandbox base again after a failed build', async () => {
  const failure = new Error('Build failed')
  vi.mocked(buildImageFromDockerfile).mockRejectedValueOnce(failure)

  await expect(getSandboxBaseImage({baseImage: 'node:22-slim'})).rejects.toBe(failure)
  const base = await getSandboxBaseImage({baseImage: 'node:22-slim'})

  expect(buildImageFromDockerfile).toHaveBeenCalledTimes(2)
  expect(base.tagName).toMatch(/^agent-eval\/sandbox-base:[a-f0-9]{16}$/)
})
