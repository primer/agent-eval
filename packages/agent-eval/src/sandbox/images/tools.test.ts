import {spawnSync} from 'node:child_process'
import fs from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {buffer} from 'node:stream/consumers'
import tarStream from 'tar-stream'
import {expect, test, vi} from 'vitest'
import * as z from 'zod/mini'
import {buildImage} from '../../docker'
import {getToolsImageBuild} from './tools'

vi.mock('../../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../../docker')>()
  return {
    ...original,
    buildImage: vi.fn<typeof original.buildImage>(async (_context, options) => {
      return {
        tagName: options.t ?? '',
      }
    }),
    findImage: vi.fn<typeof original.findImage>(async () => {
      return null
    }),
  }
})

const CopilotSdkPackageSchema = z.object({
  name: z.literal('@microsoft/copilot-sdk'),
  copilotCliVersion: z.string(),
})

async function getCopilotSdkPairedCliVersion(): Promise<string> {
  const entry = createRequire(import.meta.url).resolve('@microsoft/copilot-sdk')
  const packageJsonPath = path.join(path.dirname(entry), '..', '..', 'package.json')
  const pkg = CopilotSdkPackageSchema.parse(JSON.parse(await fs.readFile(packageJsonPath, 'utf8')))
  return pkg.copilotCliVersion
}

let toolsBuildDefinition: Promise<{dockerfile: string; buildargs: Record<string, string>}> | undefined

function getToolsBuildDefinition(): Promise<{dockerfile: string; buildargs: Record<string, string>}> {
  toolsBuildDefinition ??= (async () => {
    await getToolsImageBuild()

    const [context, options] = vi.mocked(buildImage).mock.calls[0]!
    const archive = await buffer(context)
    const extract = tarStream.extract()
    let dockerfile = ''

    extract.on('entry', (header, stream, next) => {
      if (header.name === 'Dockerfile') {
        stream.on('data', chunk => {
          if (!Buffer.isBuffer(chunk)) {
            extract.destroy(new TypeError('Expected a Buffer from the tar archive'))
            return
          }
          dockerfile += chunk.toString('utf8')
        })
      }
      stream.on('end', next)
      stream.resume()
    })
    await new Promise<void>((resolve, reject) => {
      extract.on('finish', resolve)
      extract.on('error', reject)
      extract.end(archive)
    })

    const buildargs = Object.fromEntries(
      Object.entries(options.buildargs ?? {}).map(([key, value]) => {
        return [key, String(value)]
      }),
    )
    return {dockerfile, buildargs}
  })()

  return toolsBuildDefinition
}

async function runAgentBrowserInstall(
  failedStep: '' | 'mise install' | 'mise where' | 'install' | 'curl' | 'sha256sum' = '',
) {
  const {dockerfile, buildargs} = await getToolsBuildDefinition()
  const install = dockerfile
    .replace(/\\\n\s*/g, ' ')
    .split('\n')
    .find(line => {
      return line.startsWith('RUN ') && line.includes('github:vercel-labs/agent-browser')
    })
  if (!install) {
    throw new Error('The tools image does not install agent-browser')
  }

  const commands = `
mkdir() { :; }
cd() { printf 'directory %s\\n' "$*" >&2; }
mise() {
  printf 'mise %s\\n' "$*" >&2
  case "$1" in
    install)
      if [ "$TEST_FAILED_STEP" = "mise install" ]; then
        printf 'mise install failed\\n' >&2
        return 1
      fi
      ;;
    where)
      if [ "$TEST_FAILED_STEP" = "mise where" ]; then
        printf 'mise where failed\\n' >&2
        return 1
      fi
      printf '/mise/agent-browser\\n'
      ;;
    *) return 1 ;;
  esac
}
install() {
  test "$1" = "-m" || return 1
  case "$2" in
    755|0755) ;;
    *) return 1 ;;
  esac
  test "$3" = "/mise/agent-browser/agent-browser" || return 1
  printf 'install binary %s\\n' "$4" >&2
  if [ "$TEST_FAILED_STEP" = "install" ]; then
    printf 'install failed\\n' >&2
    return 1
  fi
}
curl() {
  printf 'download %s\\n' "$*" >&2
  if [ "$TEST_FAILED_STEP" = "curl" ]; then
    printf 'download failed\\n' >&2
    return 22
  fi
}
sha256sum() {
  case "$1" in
    -c|--check) ;;
    *) return 1 ;;
  esac
  read -r digest file
  printf 'checksum %s %s\\n' "$digest" "$file" >&2
  if [ "$TEST_FAILED_STEP" = "sha256sum" ]; then
    printf 'checksum failed\\n' >&2
    return 1
  fi
}
tar() { printf 'extracted %s\\n' "$*" >&2; }
rm() { :; }
${install.slice('RUN '.length)}
`

  return spawnSync('/bin/sh', ['-c', commands], {
    encoding: 'utf8',
    env: {
      ...buildargs,
      NODE_ENV: 'test',
      PATH: '/dev/null',
      TEST_FAILED_STEP: failedStep,
    },
  })
}

test('installs the Copilot CLI version that the bundled Copilot SDK is paired with', async () => {
  const {buildargs} = await getToolsBuildDefinition()

  expect(buildargs).toMatchObject({
    COPILOT_CLI_VERSION: await getCopilotSdkPairedCliVersion(),
  })
})

test('installs the pinned browser with platform checksums through mise and copies its executable', async () => {
  const {buildargs} = await getToolsBuildDefinition()
  const result = await runAgentBrowserInstall()

  expect(result.status).toBe(0)
  expect(result.stderr).toContain('mise install github:vercel-labs/agent-browser[')
  expect(result.stderr).toContain(`platform_linux_x64_checksum=sha256:${buildargs.AGENT_BROWSER_LINUX_AMD64_SHA256}`)
  expect(result.stderr).toContain(`platform_linux_arm64_checksum=sha256:${buildargs.AGENT_BROWSER_LINUX_ARM64_SHA256}`)
  expect(result.stderr).toContain(`]@${buildargs.AGENT_BROWSER_VERSION}`)
  expect(result.stderr).toContain(`mise where github:vercel-labs/agent-browser@${buildargs.AGENT_BROWSER_VERSION}`)
  expect(result.stderr).toContain('install binary /opt/agent-eval/agent-browser/bin/agent-browser')
})

test('verifies the pinned browser source archive before extracting its skills', async () => {
  const {buildargs} = await getToolsBuildDefinition()
  const result = await runAgentBrowserInstall()

  expect(result.status).toBe(0)
  expect(result.stderr).toContain('directory /opt/agent-eval/agent-browser')
  expect(result.stderr).toContain(
    `https://github.com/vercel-labs/agent-browser/archive/${buildargs.AGENT_BROWSER_SOURCE_COMMIT}.tar.gz`,
  )
  const checksumIndex = result.stderr.indexOf(`checksum ${buildargs.AGENT_BROWSER_SOURCE_SHA256} .source.tar.gz`)
  expect(checksumIndex).toBeGreaterThanOrEqual(0)
  expect(result.stderr.indexOf('extracted ')).toBeGreaterThan(checksumIndex)
  expect(result.stderr).toContain(
    `extracted -xzf .source.tar.gz --strip-components=1 agent-browser-${buildargs.AGENT_BROWSER_SOURCE_COMMIT}/skill-data agent-browser-${buildargs.AGENT_BROWSER_SOURCE_COMMIT}/skills/agent-browser/SKILL.md`,
  )
})

test.each([
  {
    step: 'mise install',
    message: 'mise install failed',
    skipped: 'install binary',
  },
  {
    step: 'mise where',
    message: 'mise where failed',
    skipped: 'install binary',
  },
  {
    step: 'install',
    message: 'install failed',
    skipped: 'download ',
  },
  {
    step: 'curl',
    message: 'download failed',
    skipped: 'checksum ',
  },
  {
    step: 'sha256sum',
    message: 'checksum failed',
    skipped: 'extracted ',
  },
] as const)('stops browser installation when $step fails', async ({step, message, skipped}) => {
  const result = await runAgentBrowserInstall(step)

  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(message)
  expect(result.stderr).not.toContain(skipped)
  expect(result.stderr).not.toContain('extracted ')
})
