import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir, mkdtempDisposable, readFile, realpath, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join} from 'node:path'
import {CopilotClient, RuntimeConnection} from '@microsoft/copilot-sdk'

async function probeRunnerSandbox() {
  const [cliPath, ...extra] = process.argv.slice(2)
  if (!cliPath || !isAbsolute(cliPath) || extra.length > 0) {
    throw new Error('Pass the absolute path to the Copilot CLI executable as the only argument')
  }
  if (process.platform !== 'linux') {
    throw new Error('This probe only exercises the Linux command sandbox')
  }

  await using root = await mkdtempDisposable(join(await realpath(tmpdir()), 'agent-eval-runner-sandbox-'))
  const workspace = join(root.path, 'workspace')
  const home = join(root.path, 'home')
  const outsideFile = join(root.path, 'outside.txt')
  const marker = randomUUID()
  await Promise.all([mkdir(workspace), mkdir(home), writeFile(outsideFile, marker)])

  await using client = new CopilotClient({
    mode: 'empty',
    runtime: RuntimeConnection.forSpawnedStdio({
      path: cliPath,
      args: ['--disable-client-telemetry'],
      workingDirectory: workspace,
      baseDirectory: join(home, '.copilot'),
      env: {
        HOME: home,
        PATH: '/usr/local/bin:/usr/bin:/bin',
      },
    }),
    github: {useLoggedInUser: false},
    observability: {logLevel: 'none'},
  })
  await client.start()
  const {version} = await client.getStatus()
  const support = await client.rpc.sandbox.getHostSupport()
  if (!support.supported) {
    throw new Error(
      `Copilot CLI ${version} cannot sandbox commands on this host: ${support.reason ?? 'unknown reason'}`,
    )
  }

  await using session = await client.createSession({
    tools: {availableTools: []},
    permissions: {
      sandbox: {
        enabled: true,
        allowBypass: false,
        allowDevToolAccess: false,
        allowTempStorage: false,
        userPolicy: {
          filesystem: {deniedPaths: [outsideFile]},
          network: {allowOutbound: false, allowLocalNetwork: false},
        },
      },
    },
  })
  const {config, disabledForSession} = await session.rpc.sandbox.getState()
  assert(
    !disabledForSession &&
      config !== null &&
      typeof config === 'object' &&
      !Array.isArray(config) &&
      config.enabled === true &&
      config.allowBypass === false,
    'The runtime did not enable the requested no-bypass sandbox',
  )

  // This is the SDK's user-requested shell path, not a model-issued tool call.
  const inside = await session.rpc.shell.executeUserRequested({
    requestId: randomUUID(),
    command: "printf '%s' workspace-ok > result.txt && cat result.txt",
  })
  assert(inside.success, `Workspace command failed: ${inside.error ?? inside.output}`)
  assert.equal(inside.output.trim(), 'workspace-ok')
  assert.equal(await readFile(join(workspace, 'result.txt'), 'utf8'), 'workspace-ok')

  const read = await session.rpc.shell.executeUserRequested({
    requestId: randomUUID(),
    command: 'cat ../outside.txt',
  })
  assert(
    !read.success && read.exitCode === 1 && !read.output.includes(marker),
    'The shell did not deny the fixture read',
  )

  const write = await session.rpc.shell.executeUserRequested({
    requestId: randomUUID(),
    command: "printf '%s' changed > ../outside.txt",
  })
  assert(!write.success && write.exitCode === 1, 'The shell did not deny the fixture write')
  assert.equal(await readFile(outsideFile, 'utf8'), marker, 'The denied fixture was modified')

  return version
}

try {
  const version = await probeRunnerSandbox()
  console.log(`Copilot CLI ${version}: workspace read/write allowed; denied fixture read/write blocked`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
