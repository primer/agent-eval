import {execFileSync, spawn, type ChildProcessWithoutNullStreams} from 'node:child_process'
import {appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {expect, test} from 'vitest'

const repositoryRoot = resolve(import.meta.dirname, '..')

function createFixture() {
  const root = mkdtempSync(join(repositoryRoot, 'node_modules', '.package-source-test-'))
  const bin = join(root, 'bin')
  const gateBin = join(root, 'gate-bin')
  const scripts = join(root, 'script')
  const eventsPath = join(root, 'events')
  mkdirSync(bin)
  mkdirSync(gateBin)
  mkdirSync(scripts)
  writeFileSync(eventsPath, '')
  for (const script of ['package-source.sh', 'run-benchmark.sh', 'run-experiment.sh']) {
    copyFileSync(join(repositoryRoot, 'script', script), join(scripts, script))
  }

  const fakeProcess = `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const root = process.env.TEST_ROOT
const port = process.env.REGISTRY_PROXY_PORT
const events = path.join(root, 'events')
const record = value => fs.appendFileSync(events, value + '\\n')
const ready = path.join(root, 'ready-' + port + '-' + process.pid)
if (path.basename(process.argv[1]) === 'gh') {
  if (process.argv[2] !== 'cfs' || process.argv[3] !== '--') {
    throw new Error('Unexpected gh command: ' + process.argv.slice(2).join(' '))
  }
  const markReady = () => {
    fs.writeFileSync(ready, '')
    if (process.env.REGISTRY_PROXY_READY_FILE) {
      fs.writeFileSync(process.env.REGISTRY_PROXY_READY_FILE, '')
    }
  }
  process.on('SIGUSR1', markReady)
  process.on('SIGTERM', () => {
    fs.rmSync(ready, {force: true})
    record('gh:stop:' + process.pid)
    process.exit(0)
  })
  record('gh:start:' + port + ':' + process.pid + ':' + process.env.REGISTRY_PROXY_LISTEN_HOST)
  if (process.env.GH_HOLD_READY !== '1') markReady()
} else {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => record('node:signal:' + process.pid + ':' + signal))
  }
  process.on('SIGUSR1', () => {
    const proxyUp = fs.readdirSync(root).some(name => name.startsWith('ready-' + port + '-'))
    record('node:cleanup:' + process.pid + ':' + (proxyUp ? 'proxy-up' : 'proxy-down'))
    process.exit(0)
  })
  record('node:start:' + process.pid)
}
setInterval(() => {}, 1000)
`
  writeFileSync(join(bin, 'gh'), fakeProcess, {mode: 0o755})
  writeFileSync(join(bin, 'node'), fakeProcess, {mode: 0o755})
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/bash
for arg in "$@"; do
  url="$arg"
done
printf 'curl:%s\\n' "$url" >> "$TEST_ROOT/events"
port="\${url%/-/ping}"
port="\${port##*:}"
if [[ -f "$TEST_ROOT/external-$port" ]]; then
  exit 0
fi
compgen -G "$TEST_ROOT/ready-$port-*" >/dev/null
`,
    {mode: 0o755},
  )
  writeFileSync(
    join(gateBin, 'sleep'),
    `#!${process.execPath}
const fs = require('node:fs')
const events = process.env.TEST_ROOT + '/events'
process.on('SIGUSR1', () => {
  fs.appendFileSync(events, 'sleep:stop:' + process.pid + '\\n')
  process.exit(0)
})
fs.appendFileSync(events, 'sleep:start:' + process.pid + '\\n')
setInterval(() => {}, 1000)
`,
    {mode: 0o755},
  )

  const children: Array<ChildProcessWithoutNullStreams> = []
  const diagnostics: Array<string> = []

  function events() {
    return readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean)
  }

  function start(
    args: Array<string>,
    options: {port: string; holdReady?: boolean; host?: string; gateSleep?: boolean},
  ) {
    const child = spawn('bash', args, {
      cwd: root,
      env: {
        PATH: `${options.gateSleep ? `${gateBin}:` : ''}${bin}:/usr/bin:/bin`,
        HOME: root,
        TEST_ROOT: root,
        AGENT_EVAL_PACKAGE_SOURCE: 'cfs',
        REGISTRY_PROXY_PORT: options.port,
        REGISTRY_PROXY_LISTEN_HOST: options.host ?? '127.0.0.1',
        GH_HOLD_READY: options.holdReady ? '1' : '0',
        RUN_DATE: '2026-01-01',
        SHARD: '1/2',
      },
    })
    children.push(child)
    child.stdout.on('data', data => {
      diagnostics.push(data.toString())
    })
    child.stderr.on('data', data => {
      diagnostics.push(data.toString())
    })
    child.on('exit', (code, signal) => {
      appendFileSync(eventsPath, `exit:${child.pid}:${code}:${signal}\n`)
    })
    return child
  }

  async function waitFor(predicate: (lines: Array<string>) => boolean) {
    return new Promise<Array<string>>((resolvePromise, reject) => {
      const watcher = watch(root, check)
      const timeout = setTimeout(() => {
        watcher.close()
        reject(new Error(`Timed out waiting for an event:\n${events().join('\n')}\n${diagnostics.join('')}`))
      }, 10000)
      function check() {
        const lines = events()
        if (predicate(lines)) {
          clearTimeout(timeout)
          watcher.close()
          resolvePromise(lines)
        }
      }
      check()
    })
  }

  function signal(pid: number, name: NodeJS.Signals) {
    try {
      process.kill(pid, name)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
        throw error
      }
    }
  }

  async function dispose() {
    const lines = events()
    for (const line of lines) {
      const parts = line.split(':')
      if (parts[0] === 'gh' && parts[1] === 'start' && !lines.includes(`gh:stop:${parts[3]}`)) {
        signal(Number(parts[3]), 'SIGKILL')
      }
      if (
        parts[0] === 'node' &&
        parts[1] === 'start' &&
        !lines.some(event => {
          return event.startsWith(`node:cleanup:${parts[2]}:`)
        })
      ) {
        signal(Number(parts[2]), 'SIGKILL')
      }
      if (parts[0] === 'sleep' && parts[1] === 'start' && !lines.includes(`sleep:stop:${parts[2]}`)) {
        signal(Number(parts[2]), 'SIGKILL')
      }
    }
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
    await Promise.all(
      children.map(async child => {
        if (child.exitCode === null && child.signalCode === null) {
          await new Promise<void>(resolvePromise => {
            child.once('close', () => {
              resolvePromise()
            })
          })
        }
      }),
    )
    rmSync(root, {recursive: true, force: true})
  }

  return {
    root,
    start,
    events,
    waitFor,
    signal,
    dispose,
  }
}

const configure = [
  '-c',
  `set -euo pipefail
repository_root="$TEST_ROOT"
source "$TEST_ROOT/script/package-source.sh"
configure_package_source
printf 'configured:%s\\n' "$AGENT_EVAL_NPM_REGISTRY" >> "$TEST_ROOT/events"
IFS= read -r _
`,
]

test('cfs starts a proxy and normalizes IPv6 loopback for the sandbox', {timeout: 15000}, async () => {
  const fixture = createFixture()
  try {
    fixture.start(configure, {
      port: '42111',
      host: '::1',
    })

    const lines = await fixture.waitFor(events => {
      return events.some(line => {
        return line.startsWith('configured:')
      })
    })

    expect(lines).toContain('configured:http://host.docker.internal:42111/')
    expect(lines).toContain('curl:http://127.0.0.1:42111/-/ping')
    expect(lines).toContainEqual(expect.stringMatching(/^gh:start:42111:\d+:127\.0\.0\.1$/))
  } finally {
    await fixture.dispose()
  }
})

test('concurrent cfs invocations on the same port do not both launch a proxy', {timeout: 15000}, async () => {
  const fixture = createFixture()
  try {
    fixture.start(configure, {
      port: '42112',
      holdReady: true,
    })
    await fixture.waitFor(events => {
      return events.some(line => {
        return line.startsWith('gh:start:42112:')
      })
    })
    const second = fixture.start(configure, {
      port: '42112',
      holdReady: true,
    })

    const lines = await fixture.waitFor(events => {
      return (
        events.filter(line => {
          return line.startsWith('gh:start:42112:')
        }).length > 1 ||
        events.some(line => {
          return line.startsWith(`exit:${second.pid}:`)
        })
      )
    })

    expect(
      lines.filter(line => {
        return line.startsWith('gh:start:42112:')
      }),
    ).toHaveLength(1)
    expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^exit:${second.pid}:[1-9]\\d*:null$`)))
  } finally {
    await fixture.dispose()
  }
})

test('concurrent cfs invocations on different ports can both start', {timeout: 15000}, async () => {
  const fixture = createFixture()
  try {
    fixture.start(configure, {
      port: '42113',
      holdReady: true,
    })
    await fixture.waitFor(events => {
      return events.some(line => {
        return line.startsWith('gh:start:42113:')
      })
    })
    fixture.start(configure, {
      port: '42114',
      holdReady: true,
    })

    const lines = await fixture.waitFor(events => {
      return events.some(line => {
        return line.startsWith('gh:start:42114:')
      })
    })
    for (const port of ['42113', '42114']) {
      const start = lines.find(line => {
        return line.startsWith(`gh:start:${port}:`)
      })
      expect(start).toBeDefined()
      fixture.signal(Number(start?.split(':')[3]), 'SIGUSR1')
    }
    const configured = await fixture.waitFor(events => {
      return (
        events.filter(line => {
          return line.startsWith('configured:')
        }).length === 2
      )
    })
    expect(configured).toContain('configured:http://host.docker.internal:42113/')
    expect(configured).toContain('configured:http://host.docker.internal:42114/')
  } finally {
    await fixture.dispose()
  }
})

test('a different listener cannot make an unready proxy start evaluation', {timeout: 15000}, async () => {
  const fixture = createFixture()
  try {
    const wrapper = fixture.start([join(fixture.root, 'script', 'run-benchmark.sh'), 'example', 'run'], {
      port: '42116',
      holdReady: true,
      gateSleep: true,
    })
    const started = await fixture.waitFor(events => {
      return (
        events.some(line => {
          return line.startsWith('gh:start:42116:')
        }) &&
        events.some(line => {
          return line.startsWith('sleep:start:')
        })
      )
    })
    const sleepStart = started.find(line => {
      return line.startsWith('sleep:start:')
    })
    expect(sleepStart).toBeDefined()
    writeFileSync(join(fixture.root, 'external-42116'), '')
    expect(
      execFileSync(join(fixture.root, 'bin', 'curl'), ['http://127.0.0.1:42116/-/ping'], {
        env: {
          TEST_ROOT: fixture.root,
        },
        encoding: 'utf8',
      }),
    ).toBe('')

    fixture.signal(Number(sleepStart?.split(':')[2]), 'SIGUSR1')
    const retried = await fixture.waitFor(events => {
      return (
        events.filter(line => {
          return line.startsWith('sleep:start:')
        }).length > 1 ||
        events.some(line => {
          return line.startsWith('node:start:') || line.startsWith(`exit:${wrapper.pid}:`)
        })
      )
    })

    expect(
      retried.filter(line => {
        return line.startsWith('sleep:start:')
      }),
    ).toHaveLength(2)
    expect(
      retried.some(line => {
        return line.startsWith('node:start:') || line.startsWith(`exit:${wrapper.pid}:`)
      }),
    ).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test.each([
  ['benchmark', 'run', 'SIGINT'],
  ['benchmark', 'run', 'SIGTERM'],
  ['benchmark', 'shard', 'SIGINT'],
  ['benchmark', 'shard', 'SIGTERM'],
  ['experiment', 'run', 'SIGINT'],
  ['experiment', 'run', 'SIGTERM'],
  ['experiment', 'shard', 'SIGINT'],
  ['experiment', 'shard', 'SIGTERM'],
] as const)(
  '%s %s forwards %s and waits for node cleanup before stopping the proxy',
  {timeout: 15000},
  async (kind, mode, signal) => {
    const fixture = createFixture()
    try {
      const wrapper = fixture.start([join(fixture.root, 'script', `run-${kind}.sh`), 'example', mode], {
        port: '42115',
      })
      const started = await fixture.waitFor(events => {
        return events.some(line => {
          return line.startsWith('node:start:')
        })
      })
      const nodeStart = started.find(line => {
        return line.startsWith('node:start:')
      })
      const proxyStart = started.find(line => {
        return line.startsWith('gh:start:42115:')
      })
      expect(nodeStart).toBeDefined()
      expect(proxyStart).toBeDefined()
      const nodePid = Number(nodeStart?.split(':')[2])
      const proxyPid = Number(proxyStart?.split(':')[3])

      wrapper.kill(signal)
      await fixture.waitFor(events => {
        return events.includes(`node:signal:${nodePid}:${signal}`)
      })
      fixture.signal(nodePid, 'SIGUSR1')
      const finished = await fixture.waitFor(events => {
        return events.some(line => {
          return line.startsWith(`exit:${wrapper.pid}:`)
        })
      })

      expect(finished).toContain(`node:cleanup:${nodePid}:proxy-up`)
      expect(finished).toContain(`gh:stop:${proxyPid}`)
      expect(finished).toContain(`exit:${wrapper.pid}:${signal === 'SIGINT' ? 130 : 143}:null`)
      expect(finished.indexOf(`node:cleanup:${nodePid}:proxy-up`)).toBeLessThan(finished.indexOf(`gh:stop:${proxyPid}`))
    } finally {
      await fixture.dispose()
    }
  },
)
