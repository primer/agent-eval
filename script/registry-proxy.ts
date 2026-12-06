import {spawn} from 'node:child_process'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {isIP} from 'node:net'
import {constants} from 'node:os'
import path from 'node:path'

const cfsRegistry = 'https://pkgs.dev.azure.com/github-cfs/GitHubCFS/_packaging/github-cfs-oss/npm/registry/'

export function parseCfsToken(npmrc: string): string {
  const prefix = `${cfsRegistry.replace(/^https:/, '')}:_authToken=`
  for (const line of npmrc.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith(prefix)) {
      const token = trimmed.slice(prefix.length).trim()
      if (token) {
        return token
      }
    }
  }
  throw new Error('No CFS npm token found in NPM_CONFIG_USERCONFIG; run this through gh cfs')
}

export function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') {
    return 4873
  }
  const port = Number(value)
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error('REGISTRY_PROXY_PORT must be an integer from 1 to 65535')
  }
  return port
}

export function parseListenHost(value: string | undefined): string {
  if (value === undefined) {
    return '127.0.0.1'
  }
  // Node resolves localhost to ::1 first, which the IPv4 readiness check and containers cannot reach
  if (value === 'localhost') {
    return '127.0.0.1'
  }
  if (isIP(value) === 0) {
    throw new Error('REGISTRY_PROXY_LISTEN_HOST must be an IPv4 or IPv6 address, or localhost')
  }
  return value
}

export function createVerdaccioConfig(directory: string, host: string, port: number): string {
  const config = {
    storage: path.join(directory, 'storage'),
    listen: isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`,
    web: {
      enable: false,
    },
    auth: {
      htpasswd: {
        file: path.join(directory, 'htpasswd'),
        // Disable registration so no user can authenticate and publish
        max_users: -1,
      },
    },
    uplinks: {
      cfs: {
        url: cfsRegistry,
        timeout: '60s',
        auth: {
          type: 'bearer',
          token_env: 'CFS_NPM_TOKEN',
        },
      },
    },
    packages: {
      '**': {
        access: '$anonymous',
        publish: '$authenticated',
        unpublish: '$authenticated',
        proxy: 'cfs',
      },
    },
    log: {
      type: 'stdout',
      format: 'pretty',
      level: 'http',
    },
  }
  // JSON is valid YAML
  return `${JSON.stringify(config, null, 2)}\n`
}

if (import.meta.main) {
  const userconfig = process.env.NPM_CONFIG_USERCONFIG
  if (!userconfig) {
    throw new Error('NPM_CONFIG_USERCONFIG is not set; run this through gh cfs')
  }
  const token = parseCfsToken(readFileSync(userconfig, 'utf8'))
  const host = parseListenHost(process.env.REGISTRY_PROXY_LISTEN_HOST)
  const port = parsePort(process.env.REGISTRY_PROXY_PORT)
  const directory = path.resolve(import.meta.dirname, '..', '.registry-proxy', String(port))
  const configPath = path.join(directory, 'config.yaml')
  mkdirSync(directory, {
    recursive: true,
  })
  writeFileSync(configPath, createVerdaccioConfig(directory, host, port))

  const child = spawn('verdaccio', ['--config', configPath], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: {
      ...process.env,
      CFS_NPM_TOKEN: token,
    },
  })
  const readyFile = process.env.REGISTRY_PROXY_READY_FILE
  let markerWritten = false
  let markerFailed = false
  child.on('message', message => {
    if (
      !readyFile ||
      markerWritten ||
      markerFailed ||
      typeof message !== 'object' ||
      message === null ||
      !('verdaccio_started' in message) ||
      message.verdaccio_started !== true
    ) {
      return
    }
    try {
      writeFileSync(readyFile, 'ready\n', {
        flag: 'wx',
      })
      markerWritten = true
    } catch {
      markerFailed = true
      process.stderr.write('Cannot write Verdaccio readiness marker\n')
      child.kill('SIGTERM')
    }
  })
  const signals: Array<NodeJS.Signals> = ['SIGINT', 'SIGTERM']
  for (const signal of signals) {
    process.on(signal, () => {
      child.kill(signal)
    })
  }
  child.on('error', error => {
    process.stderr.write(`Cannot start verdaccio: ${error.message}\n`)
    process.exit(1)
  })
  child.on('exit', (code, signal) => {
    if (markerFailed) {
      process.exit(1)
    }
    if (signal) {
      process.exit(128 + constants.signals[signal])
    }
    process.exit(code ?? 1)
  })
}
