import {spawn} from 'node:child_process'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect, test} from 'vitest'
import type {TestContext} from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
const scenarios = ['000-checks', '000-llm-as-a-judge', '000-nextjs-template', '000-vite-template']
// Shorter than the 10 second test timeout so runBuilds can stop the script and
// report its output first.
const buildTimeout = 8_000
const stub = `#!${process.execPath}
import {appendFile, readFile} from 'node:fs/promises'
import path from 'node:path'

let command = path.basename(process.argv[1])
let args = process.argv.slice(2)
if (command === 'gh') {
  if (args[0] !== 'cfs' || args[1] !== '--' || args[2] !== 'docker') {
    process.exit(2)
  }
  command = 'docker'
  args = args.slice(3)
}
const name = command === 'docker'
  ? args[args.indexOf('--tag') + 1].split('/').at(-1).replace(/:local$/, '')
  : args[4]
const failing = command === 'docker'
  ? process.env.FAIL_DOCKER_SCENARIO === name
  : process.env.FAIL_EVAL_SCENARIO === name
const phase = command === 'docker' ? 'docker' : 'eval'
await appendFile(process.env.SCENARIO_TEST_EVENTS, 'EVENT ' + phase + '-start ' + name + '\\n')
if (command === 'docker') {
  const via = path.basename(process.argv[1]) === 'gh' ? 'gh' : 'docker'
  const buildArg = args[args.indexOf('--build-arg') + 1]
  await appendFile(process.env.SCENARIO_TEST_EVENTS, 'COMMAND ' + via + ' ' + name + ' ' + buildArg + '\\n')
}
if (command === 'docker' && process.env.SCENARIO_TEST_CAPTURE_SECRET === '1') {
  const secret = args[args.indexOf('--secret') + 1]
  await appendFile(process.env.SCENARIO_TEST_EVENTS, 'SECRET ' + JSON.stringify(secret) + '\\n')
}
if (command === 'node') {
  await appendFile(process.env.SCENARIO_TEST_EVENTS, 'SCENARIOS ' + name + ' ' + args[5] + '\\n')
}
console.log(phase + ' output for ' + name)
if (process.env.SCENARIO_TEST_STDERR === '1') {
  console.error(phase + ' diagnostic for ' + name)
}
if (command === 'docker' && process.env.SCENARIO_TEST_DOCKER_STARTS) {
  const expected = Number(process.env.SCENARIO_TEST_DOCKER_STARTS)
  let started = 0
  for (let attempt = 0; attempt < 500 && started < expected; attempt++) {
    const events = await readFile(process.env.SCENARIO_TEST_EVENTS, 'utf8')
    started = events.split('\\n').filter(line => line.startsWith('EVENT docker-start ')).length
    if (started < expected) {
      await new Promise(resolve => {
        setTimeout(resolve, 10)
      })
    }
  }
  if (started < expected) {
    console.error('Expected ' + expected + ' concurrent Docker builds, observed ' + started)
    process.exit(1)
  }
}
if (failing && process.env.SCENARIO_TEST_WAIT_FOR_START) {
  const expected = 'EVENT docker-start ' + process.env.SCENARIO_TEST_WAIT_FOR_START + '\\n'
  for (let attempt = 0; attempt < 200; attempt++) {
    if ((await readFile(process.env.SCENARIO_TEST_EVENTS, 'utf8')).includes(expected)) {
      break
    }
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })
  }
}
await new Promise(resolve => {
  setTimeout(resolve, Number(process.env.SCENARIO_TEST_DELAY ?? (failing ? 30 : process.env.SCENARIO_TEST_RUNNING_DELAY ?? 300)))
})
if (failing) {
  console.error(phase + ' failed for ' + name)
  await appendFile(process.env.SCENARIO_TEST_EVENTS, 'EVENT ' + phase + '-fail ' + name + '\\n')
  process.exitCode = 1
} else {
  await appendFile(process.env.SCENARIO_TEST_EVENTS, 'EVENT ' + phase + '-end ' + name + '\\n')
}
`

type BuildResult = {
  code: number | null
  stdout: string
  stderr: string
  events: string
  streamedBeforeExit: boolean
}

async function fixture(t: TestContext): Promise<string> {
  const scratch = path.join(root, '.turbo')
  await mkdir(scratch, {
    recursive: true,
  })
  const directory = await mkdtemp(path.join(scratch, 'scenario-image-test-'))
  t.onTestFinished(async () => {
    await rm(directory, {
      force: true,
      recursive: true,
    })
  })
  for (const name of ['docker', 'gh', 'node']) {
    await writeFile(path.join(directory, name), stub, {
      mode: 0o755,
    })
  }
  await writeFile(path.join(directory, 'events'), '')
  return directory
}

async function runBuilds(
  t: TestContext,
  names: ReadonlyArray<string>,
  variables: NodeJS.ProcessEnv = {},
  fixtureDirectory?: string,
): Promise<BuildResult> {
  const directory = fixtureDirectory ?? (await fixture(t))
  const eventsPath = path.join(directory, 'events')
  const env = {
    ...process.env,
    PATH: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
    SCENARIO_TEST_EVENTS: eventsPath,
    AGENT_EVAL_PACKAGE_SOURCE: 'cfs',
    SCENARIO_BUILD_CONCURRENCY: undefined,
    CFS_TOKEN_FILE: '/dev/null',
    CFS_FEED_TOKEN_FILE: undefined,
    AZURE_FEDERATED_TOKEN_FILE: undefined,
    FAIL_DOCKER_SCENARIO: undefined,
    FAIL_EVAL_SCENARIO: undefined,
    SCENARIO_TEST_CAPTURE_SECRET: undefined,
    SCENARIO_TEST_DELAY: undefined,
    SCENARIO_TEST_DOCKER_STARTS: undefined,
    SCENARIO_TEST_RUNNING_DELAY: undefined,
    SCENARIO_TEST_STDERR: undefined,
    SCENARIO_TEST_WAIT_FOR_START: undefined,
    FORCE_COLOR: '0',
    NO_COLOR: undefined,
    ...variables,
  }
  // Run the script in its own process group so cleanup also stops its workers
  // and stub builds before the fixture directory is removed.
  const child = spawn(process.execPath, [path.join(root, 'script', 'build-scenario-images.ts'), ...names], {
    cwd: root,
    env,
    detached: true,
  })
  const closed = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  let timedOut = false
  function stop(): void {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return
    }
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
  }
  t.onTestFinished(async () => {
    stop()
    await closed.catch(() => {
      return null
    })
  })

  let stdout = ''
  let stderr = ''
  let streamedBeforeExit = false
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdout += chunk
    if (stdout.includes('docker output for') && child.exitCode === null) {
      streamedBeforeExit = true
    }
  })
  child.stderr.on('data', chunk => {
    stderr += chunk
  })

  const timeout = setTimeout(() => {
    timedOut = true
    stop()
  }, buildTimeout)
  let code: number | null
  try {
    code = await closed
  } finally {
    clearTimeout(timeout)
  }
  if (timedOut) {
    throw new Error(`Build script did not exit within ${buildTimeout} ms\n${stderr}`)
  }

  return {
    code,
    stdout,
    stderr,
    streamedBeforeExit,
    events: await readFile(eventsPath, 'utf8'),
  }
}

function expectBuildOrder(events: string, names: ReadonlyArray<string>, concurrency: number): void {
  const active = new Set<string>()
  const phases = new Map<string, string>()
  let maximum = 0
  for (const line of events.split('\n')) {
    if (!line.startsWith('EVENT ')) {
      continue
    }
    const [, event, name] = line.split(' ')
    switch (event) {
      case 'docker-start':
        expect(phases.has(name)).toBe(false)
        phases.set(name, 'docker')
        active.add(name)
        maximum = Math.max(maximum, active.size)
        expect(active.size).toBeLessThanOrEqual(concurrency)
        break
      case 'docker-end':
        expect(phases.get(name)).toBe('docker')
        phases.set(name, 'built')
        break
      case 'eval-start':
        expect(phases.get(name)).toBe('built')
        phases.set(name, 'eval')
        break
      case 'eval-end':
        expect(phases.get(name)).toBe('eval')
        phases.set(name, 'complete')
        active.delete(name)
        break
      default:
        expect.unreachable(`Unexpected event: ${event}`)
    }
  }
  expect(new Set(phases.keys())).toEqual(new Set(names))
  expect(active.size).toBe(0)
  expect(maximum).toBe(concurrency)
}

for (const {concurrency, expected} of [
  {
    concurrency: '1',
    expected: 1,
  },
  {
    concurrency: '2',
    expected: 2,
  },
  {
    concurrency: undefined,
    expected: 4,
  },
]) {
  test(`builds scenarios in order with concurrency ${expected}`, async t => {
    const result = await runBuilds(t, scenarios, {
      SCENARIO_BUILD_CONCURRENCY: concurrency,
      SCENARIO_TEST_DELAY: '0',
      SCENARIO_TEST_DOCKER_STARTS: String(expected),
    })
    expect(result.code, result.stderr).toBe(0)
    expectBuildOrder(result.events, scenarios, expected)
    for (const name of scenarios) {
      expect(result.stdout).toMatch(new RegExp(`\\[${name}\\] docker output for ${name}`))
      expect(result.stdout).toMatch(new RegExp(`\\[${name}\\] eval output for ${name}`))
    }
    expect(result.stderr).toBe('')
  }, 10_000)
}

test('streams named stdout and stderr before the build exits', async t => {
  const name = scenarios[0]
  const result = await runBuilds(t, [name], {
    SCENARIO_TEST_STDERR: '1',
  })
  expect(result.code, result.stderr).toBe(0)
  expect(result.streamedBeforeExit).toBe(true)
  expect(result.stdout).toMatch(new RegExp(`\\[${name}\\] docker output for ${name}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${name}\\] docker diagnostic for ${name}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${name}\\] eval output for ${name}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${name}\\] eval diagnostic for ${name}`))
  expect(result.stdout.includes('\u001b[')).toBe(false)
}, 10_000)

test('uses distinct colors for scenario prefixes when color is enabled', async t => {
  const result = await runBuilds(t, scenarios.slice(0, 2), {
    FORCE_COLOR: '1',
    SCENARIO_TEST_DELAY: '0',
  })
  expect(result.code, result.stderr).toBe(0)
  const colors = scenarios.slice(0, 2).map(name => {
    return result.stdout.match(new RegExp(`\\u001b\\[([0-9;]+)m\\[${name}\\]\\u001b\\[39m`))?.[1]
  })
  expect(colors[0]).toBeTruthy()
  expect(colors[1]).toBeTruthy()
  expect(colors[0]).not.toBe(colors[1])
}, 10_000)

test('discovers scenarios when no names are supplied', async t => {
  const result = await runBuilds(t, [], {
    SCENARIO_TEST_DELAY: '0',
  })
  expect(result.code, result.stderr).toBe(0)
  for (const name of [...scenarios, '005-agent-enables-theme-switching']) {
    expect(result.events).toMatch(new RegExp(`EVENT eval-end ${name}`))
  }
  expect(result.events).not.toMatch(/EVENT docker-start 000-custom-image\b/)
}, 10_000)

test('builds duplicate requests once and supports the gh cfs path', async t => {
  const result = await runBuilds(t, [scenarios[0], scenarios[0], scenarios[1]], {
    SCENARIO_BUILD_CONCURRENCY: '2',
    CFS_TOKEN_FILE: undefined,
    SCENARIO_TEST_DELAY: '0',
    SCENARIO_TEST_DOCKER_STARTS: '2',
  })
  expect(result.code, result.stderr).toBe(0)
  expectBuildOrder(result.events, scenarios.slice(0, 2), 2)
  expect(result.events).toMatch(new RegExp(`COMMAND gh ${scenarios[0]} PACKAGE_SOURCE=cfs`))
}, 10_000)

test('builds with plain Docker from the public registry by default', async t => {
  const result = await runBuilds(t, [scenarios[0]], {
    AGENT_EVAL_PACKAGE_SOURCE: undefined,
    SCENARIO_TEST_DELAY: '0',
  })
  expect(result.code, result.stderr).toBe(0)
  expect(result.events).toMatch(new RegExp(`COMMAND docker ${scenarios[0]} PACKAGE_SOURCE=public`))
  expect(result.events).toMatch(new RegExp(`SCENARIOS ${scenarios[0]} --scenarios=scenarios`))
}, 10_000)

test('rejects an unknown package source before starting builds', async t => {
  const result = await runBuilds(t, [scenarios[0]], {
    AGENT_EVAL_PACKAGE_SOURCE: 'private',
  })
  expect(result.code).not.toBe(0)
  expect(result.stderr).toMatch(/Expected AGENT_EVAL_PACKAGE_SOURCE to be public or cfs, received private/)
  expect(result.events).toBe('')
})

test('rejects scenarios that do not use a local image', async t => {
  const result = await runBuilds(t, ['000-custom-image'])
  expect(result.code).not.toBe(0)
  expect(result.stderr).toMatch(
    /Scenario does not use a local image built from its Dockerfile: scenarios\/000-custom-image/,
  )
  expect(result.events).toBe('')
})

test('rejects invalid concurrency before starting builds', async t => {
  for (const concurrency of ['0', '-1', 'abc', '2.5', '999999999999999999999']) {
    const result = await runBuilds(t, [scenarios[0]], {
      SCENARIO_BUILD_CONCURRENCY: concurrency,
    })
    expect(result.code).not.toBe(0)
    expect(result.stderr).toMatch(/SCENARIO_BUILD_CONCURRENCY must be a positive integer/)
    expect(result.events).toBe('')
  }
})

test('accepts a concurrency larger than the number of scenarios', async t => {
  const result = await runBuilds(t, [scenarios[0]], {
    SCENARIO_BUILD_CONCURRENCY: String(Number.MAX_SAFE_INTEGER),
    SCENARIO_TEST_DELAY: '0',
  })
  expect(result.code, result.stderr).toBe(0)
  expect(result.events).toMatch(new RegExp(`EVENT eval-end ${scenarios[0]}`))
}, 10_000)

test('rejects CFS token files inside the Docker context', async t => {
  const result = await runBuilds(t, [scenarios[0]], {
    CFS_TOKEN_FILE: path.join(root, 'package.json'),
  })
  expect(result.code).not.toBe(0)
  expect(result.stderr).toMatch(/CFS_TOKEN_FILE must be outside the Docker build context/)
  expect(result.events).toBe('')
})

test('passes a token path with shell metacharacters as one argument without logging it', async t => {
  const directory = await fixture(t)
  const specialDirectory = path.join(directory, `token '";$(printf INJECTED);#`)
  await mkdir(specialDirectory)
  const tokenPath = `${specialDirectory}${path.sep}${path.relative(specialDirectory, '/dev/null')}`
  const result = await runBuilds(
    t,
    [scenarios[0]],
    {
      CFS_TOKEN_FILE: tokenPath,
      SCENARIO_TEST_CAPTURE_SECRET: '1',
      SCENARIO_TEST_DELAY: '0',
    },
    directory,
  )
  expect(result.code, result.stderr).toBe(0)
  expect(result.events.split('\n')).toContain(`SECRET ${JSON.stringify(`id=cfs_feed_token,src=${tokenPath}`)}`)
  expect(result.stdout.includes(tokenPath)).toBe(false)
  expect(result.stdout).not.toMatch(/INJECTED/)
}, 10_000)

test('stops active and queued builds after the first Docker failure', async t => {
  const result = await runBuilds(t, scenarios, {
    SCENARIO_BUILD_CONCURRENCY: '2',
    FAIL_DOCKER_SCENARIO: scenarios[0],
    SCENARIO_TEST_RUNNING_DELAY: '1000',
    SCENARIO_TEST_WAIT_FOR_START: scenarios[1],
  })
  expect(result.code).not.toBe(0)
  expect(result.stderr).toMatch(new RegExp(`Failed ${scenarios[0]}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${scenarios[0]}\\] docker failed for ${scenarios[0]}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${scenarios[0]}\\] docker failed with exit code 1`))
  expect(result.events).not.toMatch(new RegExp(`EVENT eval-start ${scenarios[0]}`))
  expect(result.events).not.toMatch(new RegExp(`EVENT docker-start ${scenarios[2]}`))
  expect(result.events).not.toMatch(new RegExp(`EVENT docker-start ${scenarios[3]}`))
  expect(result.events).toMatch(new RegExp(`EVENT docker-start ${scenarios[1]}`))
  expect(result.events).not.toMatch(new RegExp(`EVENT docker-end ${scenarios[1]}`))
  expect(result.events).not.toMatch(new RegExp(`EVENT eval-start ${scenarios[1]}`))
}, 10_000)

test('stops queued builds when the agent-eval image fails', async t => {
  const result = await runBuilds(t, scenarios.slice(0, 2), {
    SCENARIO_BUILD_CONCURRENCY: '1',
    FAIL_EVAL_SCENARIO: scenarios[0],
  })
  expect(result.code).not.toBe(0)
  expect(result.stderr).toMatch(new RegExp(`Failed ${scenarios[0]}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${scenarios[0]}\\] eval failed for ${scenarios[0]}`))
  expect(result.stdout).toMatch(new RegExp(`\\[${scenarios[0]}\\] node failed with exit code 1`))
  expect(result.events).not.toMatch(new RegExp(`EVENT docker-start ${scenarios[1]}`))
}, 10_000)
