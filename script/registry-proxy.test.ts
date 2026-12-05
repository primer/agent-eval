import {spawn} from 'node:child_process'
import {EventEmitter} from 'node:events'
import {constants} from 'node:os'
import path from 'node:path'
import {expect, test} from 'vitest'
import {createVerdaccioConfig, parseCfsToken, parseListenHost, parsePort} from './registry-proxy'

const registry = '//pkgs.dev.azure.com/github-cfs/GitHubCFS/_packaging/github-cfs-oss/npm/registry/'

test('reads the CFS token from the wrapped npmrc', () => {
  const npmrc = `registry=https:${registry}\n${registry}:_authToken=secret-token\n`
  expect(parseCfsToken(npmrc)).toBe('secret-token')
})

test.each(['', '//registry.npmjs.org/:_authToken=other\n', `${registry}:_authToken=\n`])(
  'rejects an npmrc without a CFS token (%j)',
  npmrc => {
    expect(() => parseCfsToken(npmrc)).toThrow('run this through gh cfs')
  },
)

test('defaults the port and rejects invalid values', () => {
  expect(parsePort(undefined)).toBe(4873)
  expect(parsePort('5000')).toBe(5000)
  for (const value of ['0', '65536', '48a73', '-1']) {
    expect(() => parsePort(value)).toThrow('REGISTRY_PROXY_PORT')
  }
})

test('defaults the listen host to loopback and rejects invalid values', () => {
  expect(parseListenHost(undefined)).toBe('127.0.0.1')
  expect(parseListenHost('172.17.0.1')).toBe('172.17.0.1')
  expect(parseListenHost('localhost')).toBe('127.0.0.1')
  for (const value of ['', 'example.com', '127.0.0.1:4873', '300.1.1.1']) {
    expect(() => parseListenHost(value)).toThrow('REGISTRY_PROXY_LISTEN_HOST')
  }
})

test('brackets IPv6 listen addresses', () => {
  expect(JSON.parse(createVerdaccioConfig('/cache', '::1', 4873)).listen).toBe('[::1]:4873')
})

test('proxies every package to CFS without allowing publish', () => {
  const config = JSON.parse(createVerdaccioConfig('/cache', '127.0.0.1', 4873))
  expect(config.listen).toBe('127.0.0.1:4873')
  expect(config.auth.htpasswd.max_users).toBe(-1)
  expect(config.uplinks.cfs.auth).toEqual({
    type: 'bearer',
    token_env: 'CFS_NPM_TOKEN',
  })
  expect(config.packages['**']).toMatchObject({
    access: '$anonymous',
    publish: '$authenticated',
    proxy: 'cfs',
  })
  expect(JSON.stringify(config)).not.toContain('_authToken')
})

type ProxyEvent =
  | {
      type: 'config'
      path: string
      config: {
        listen: string
        storage: string
      }
    }
  | {
      type: 'ready'
      pid: number
      ipc: boolean
      readyFile: string | undefined
    }
  | {
      type: 'signal'
      signal: string
    }
  | {
      type: 'marker'
      path: string
      content: string
      flag: string
    }
  | {
      type: 'unrelated-handled' | 'duplicate-handled'
    }

const stubVerdaccio = `
  if (process.env.TEST_PROXY_MODE === 'exit' || process.env.TEST_PROXY_MODE === 'success') {
    process.exit(process.env.TEST_PROXY_MODE === 'exit' ? 23 : 0)
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      process.stdout.write(JSON.stringify({type: 'signal', signal}) + '\\n', () => {
        process.removeAllListeners(signal)
        process.kill(process.pid, signal)
      })
    })
  }
  process.stdout.write(JSON.stringify({
    type: 'ready',
    pid: process.pid,
    ipc: typeof process.send === 'function',
    readyFile: process.env.REGISTRY_PROXY_READY_FILE,
  }) + '\\n')
  if (process.send) {
    process.send({unrelated: true})
    const reportReady = () => {
      process.send({verdaccio_started: true})
      process.send({verdaccio_started: true})
    }
    if (process.env.TEST_PROXY_MODE === 'gated') {
      process.stdin.once('data', reportReady)
    } else {
      reportReady()
    }
  }
  setInterval(() => {}, 1000)
`

// Intercept only the executable's filesystem and Verdaccio boundary. The proxy
// and its stub child remain real processes so OS signals and exit status apply.
const preload = `
  import fs from 'node:fs'
  import childProcess from 'node:child_process'
  import {syncBuiltinESMExports} from 'node:module'

  const readFileSync = fs.readFileSync
  fs.readFileSync = (file, ...args) => {
    if (file === 'fixture-npmrc') {
      return ${JSON.stringify(`${registry}:_authToken=synthetic-token\n`)}
    }
    return readFileSync(file, ...args)
  }
  fs.mkdirSync = () => {}
  let configPath
  fs.writeFileSync = (file, content, options) => {
    if (file === process.env.REGISTRY_PROXY_READY_FILE) {
      if (process.env.TEST_PROXY_MODE === 'marker-fail') {
        throw new Error('marker write failed')
      }
      process.stdout.write(JSON.stringify({type: 'marker', path: file, content, flag: options.flag}) + '\\n')
      return
    }
    configPath = file
    process.stdout.write(JSON.stringify({type: 'config', path: file, config: JSON.parse(content)}) + '\\n')
  }
  const spawn = childProcess.spawn
  childProcess.spawn = (command, args, options) => {
    if (command !== 'verdaccio' || args[0] !== '--config' || args[1] !== configPath ||
        options.env.CFS_NPM_TOKEN !== 'synthetic-token' ||
        options.env.REGISTRY_PROXY_READY_FILE !== process.env.REGISTRY_PROXY_READY_FILE) {
      throw new Error('Invalid Verdaccio launch')
    }
    if (process.env.TEST_PROXY_MODE === 'fail') {
      return spawn('registry-proxy-test-missing-verdaccio-command', args, options)
    }
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(stubVerdaccio)}], {
      ...options,
      env: {...options.env, NODE_OPTIONS: ''},
    })
    if (process.env.TEST_PROXY_MODE === 'gated') {
      let messages = 0
      child.on('message', () => {
        messages++
        const type = messages === 1 ? 'unrelated-handled' : messages === 3 ? 'duplicate-handled' : undefined
        if (type) {
          setImmediate(() => process.stdout.write(JSON.stringify({type}) + '\\n'))
        }
      })
    }
    return child
  }
  syncBuiltinESMExports()
`

function startProxy(
  mode: 'fail' | 'exit' | 'success' | 'wait' | 'marker-fail' | 'gated',
  port = 4873,
  readyFile?: string,
) {
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, 'registry-proxy.ts')], {
    env: {
      ...process.env,
      NODE_OPTIONS: `--import=data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`,
      NPM_CONFIG_USERCONFIG: 'fixture-npmrc',
      REGISTRY_PROXY_LISTEN_HOST: '127.0.0.1',
      REGISTRY_PROXY_PORT: String(port),
      REGISTRY_PROXY_READY_FILE: readyFile,
      TEST_PROXY_MODE: mode,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const events = new EventEmitter()
  const received: Array<ProxyEvent> = []
  let output = ''
  let stderr = ''
  let stubPid: number | undefined
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    output += chunk
    let newline = output.indexOf('\n')
    while (newline !== -1) {
      const event = JSON.parse(output.slice(0, newline)) as ProxyEvent
      output = output.slice(newline + 1)
      received.push(event)
      if (event.type === 'ready') {
        stubPid = event.pid
      }
      events.emit(event.type, event)
      newline = output.indexOf('\n')
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    stderr += chunk
  })
  const exited = new Promise<{code: number | null; signal: NodeJS.Signals | null}>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      resolve({
        code,
        signal,
      })
    })
  })
  const closed = new Promise<void>(resolve => {
    child.once('close', () => {
      resolve()
    })
  })

  function waitFor<T extends ProxyEvent['type']>(type: T): Promise<Extract<ProxyEvent, {type: T}>> {
    const event = received.find(item => {
      return item.type === type
    })
    if (event) {
      return Promise.resolve(event as Extract<ProxyEvent, {type: T}>)
    }
    return new Promise((resolve, reject) => {
      const onEvent = (value: Extract<ProxyEvent, {type: T}>) => {
        clearTimeout(timeout)
        resolve(value)
      }
      const timeout = setTimeout(() => {
        events.removeListener(type, onEvent)
        reject(new Error(`Timed out waiting for ${type}`))
      }, 4000)
      events.once(type, onEvent)
      void closed.then(() => {
        clearTimeout(timeout)
        events.removeListener(type, onEvent)
        reject(new Error(`Proxy exited before ${type}: ${stderr}`))
      }, reject)
    })
  }

  async function cleanup() {
    if (child.exitCode === null && child.signalCode === null) {
      if (stubPid !== undefined) {
        try {
          process.kill(stubPid, 'SIGKILL')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            throw error
          }
        }
      }
      child.kill('SIGKILL')
    }
    await closed
  }

  return {
    child,
    closed,
    cleanup,
    exited,
    getStderr: () => {
      return stderr
    },
    countEvents: (type: ProxyEvent['type']) => {
      return received.filter(event => {
        return event.type === type
      }).length
    },
    waitFor,
  }
}

test('isolates concurrent proxy configuration and storage by port', async () => {
  const first = startProxy('wait', 4873)
  const second = startProxy('wait', 4874)
  try {
    const [firstConfig, secondConfig] = await Promise.all([first.waitFor('config'), second.waitFor('config')])
    await Promise.all([first.waitFor('ready'), second.waitFor('ready')])
    expect(firstConfig.path).not.toBe(secondConfig.path)
    expect(firstConfig.config.storage).not.toBe(secondConfig.config.storage)
    expect(firstConfig.path).toBe(path.resolve(import.meta.dirname, '..', '.registry-proxy', '4873', 'config.yaml'))
    expect(secondConfig.path).toBe(path.resolve(import.meta.dirname, '..', '.registry-proxy', '4874', 'config.yaml'))
    expect(firstConfig.config.storage).toBe(path.join(path.dirname(firstConfig.path), 'storage'))
    expect(secondConfig.config.storage).toBe(path.join(path.dirname(secondConfig.path), 'storage'))
    expect(firstConfig.config.listen).toBe('127.0.0.1:4873')
    expect(secondConfig.config.listen).toBe('127.0.0.1:4874')
  } finally {
    await Promise.all([first.cleanup(), second.cleanup()])
  }
})

test('reports a Verdaccio spawn failure without exposing the token', async () => {
  const proxy = startProxy('fail')
  try {
    expect(await proxy.exited).toEqual({
      code: 1,
      signal: null,
    })
    await proxy.closed
    expect(proxy.getStderr()).toContain('Cannot start verdaccio')
    expect(proxy.getStderr()).not.toContain('synthetic-token')
  } finally {
    await proxy.cleanup()
  }
})

test.each([
  {
    mode: 'success',
    code: 0,
  },
  {
    mode: 'exit',
    code: 23,
  },
] as const)('propagates Verdaccio exit status $code', async ({mode, code}) => {
  const proxy = startProxy(mode)
  try {
    expect(await proxy.exited).toEqual({
      code,
      signal: null,
    })
  } finally {
    await proxy.cleanup()
  }
})

test('writes an invocation-specific marker only after Verdaccio reports readiness over IPC', async () => {
  const readyFile = 'fixture-ready-marker'
  const proxy = startProxy('gated', 4873, readyFile)
  try {
    const ready = await proxy.waitFor('ready')
    expect(ready.ipc).toBe(true)
    expect(ready.readyFile).toBe(readyFile)
    await proxy.waitFor('unrelated-handled')
    expect(proxy.countEvents('marker')).toBe(0)
    proxy.child.stdin.write('report ready\n')
    expect(await proxy.waitFor('marker')).toEqual({
      type: 'marker',
      path: readyFile,
      content: 'ready\n',
      flag: 'wx',
    })
    await proxy.waitFor('duplicate-handled')
    expect(proxy.countEvents('marker')).toBe(1)
    expect(proxy.child.exitCode).toBeNull()
  } finally {
    await proxy.cleanup()
  }
})

test('terminates Verdaccio and fails if the readiness marker cannot be created', async () => {
  const proxy = startProxy('marker-fail', 4873, 'fixture-ready-marker')
  try {
    const ready = await proxy.waitFor('ready')
    expect(ready.ipc).toBe(true)
    expect(await proxy.waitFor('signal')).toMatchObject({
      signal: 'SIGTERM',
    })
    expect(await proxy.exited).toEqual({
      code: 1,
      signal: null,
    })
    await proxy.closed
    expect(proxy.getStderr()).toContain('Cannot write Verdaccio readiness marker')
  } finally {
    await proxy.cleanup()
  }
})

test.each(['SIGINT', 'SIGTERM'] as const)('forwards %s and exits after its child terminates', async signal => {
  const proxy = startProxy('wait')
  try {
    const ready = await proxy.waitFor('ready')
    expect(proxy.child.kill(signal)).toBe(true)
    expect(await proxy.waitFor('signal')).toMatchObject({
      signal,
    })
    expect(await proxy.exited).toEqual({
      code: 128 + constants.signals[signal],
      signal: null,
    })
    expect(() => {
      process.kill(ready.pid, 0)
    }).toThrow(expect.objectContaining({code: 'ESRCH'}))
  } finally {
    await proxy.cleanup()
  }
})
