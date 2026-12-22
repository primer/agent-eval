import {loadNative} from '@primer/agent-eval-native/loader'
import {existsSync, realpathSync, statSync} from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'

let binding

const CONFIG_EXTENSIONS = new Set(['.cjs', '.js', '.mjs', '.ts'])

function loadBinding() {
  binding ??= loadNative('agent-eval-cli', import.meta.url)
  return binding
}

function serializeConfig(input) {
  const json = JSON.stringify(input, (key, value) => {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      throw new TypeError(
        `Unsupported config value at ${key || '<root>'}: TODO migrate JavaScript callback/value bridge`,
      )
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError(`Invalid config number at ${key || '<root>'}`)
    }
    return value
  })
  if (json === undefined) throw new TypeError('Config must be a declarative object')
  return json
}

async function loadConfigModule(kind, filepath) {
  const resolved = path.resolve(filepath)
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new Error(`could not read config ${filepath}: file does not exist`)
  }
  if (!CONFIG_EXTENSIONS.has(path.extname(resolved))) {
    throw new Error(`Unsupported config module extension: ${path.extname(resolved)}`)
  }

  const module = await import(pathToFileURL(resolved).href)
  const data = module[kind] ?? module.default
  if (data === undefined) {
    throw new Error(`Config module ${filepath} does not export ${kind} or default`)
  }
  return data
}

export async function run(args) {
  const binding = loadBinding()
  if (args[0] === 'config' && args.length === 3 && !args[2].endsWith('.json')) {
    try {
      const kind = args[1]
      if (!['benchmark', 'experiment', 'scenario'].includes(kind)) {
        throw new Error(`Unsupported config kind: ${kind}`)
      }
      const input = await loadConfigModule(kind, args[2])
      const json = serializeConfig(input)
      const parsed = binding.parseConfig(kind, json)
      return {
        exitCode: 0,
        stdout: `${JSON.stringify(JSON.parse(parsed), null, 2)}\n`,
        stderr: '',
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        exitCode: 1,
        stdout: '',
        stderr: `error: config ${args[2]}: ${message}\n`,
      }
    }
  }
  if (args[0] === 'scenario' && args[1] === 'image' && args[2] === 'build' && args[3]) {
    try {
      const scenariosArg = args.findIndex(value => value === '--scenarios' || value === '-s')
      const scenariosOption = args.find(value => value.startsWith('--scenarios='))
      const scenariosDirectory = path.resolve(
        scenariosOption?.slice('--scenarios='.length) ??
          (scenariosArg === -1 ? './scenarios' : (args[scenariosArg + 1] ?? './scenarios')),
      )
      const scenarioDirectory = path.resolve(scenariosDirectory, args[3])
      const relativeScenario = path.relative(scenariosDirectory, scenarioDirectory)
      if (
        !relativeScenario ||
        relativeScenario !== args[3] ||
        relativeScenario === '..' ||
        relativeScenario.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeScenario)
      ) {
        throw new Error(`Invalid scenario name: ${args[3]}`)
      }
      const configPath = ['.ts', '.js', '.mjs', '.cjs']
        .map(extension => path.join(scenarioDirectory, `scenario.config${extension}`))
        .find(existsSync)
      if (configPath !== undefined) {
        const realScenariosDirectory = realpathSync(scenariosDirectory)
        const realConfigPath = realpathSync(configPath)
        const relativeConfig = path.relative(realScenariosDirectory, realConfigPath)
        if (
          !relativeConfig ||
          relativeConfig === '..' ||
          relativeConfig.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relativeConfig)
        ) {
          throw new Error(`Scenario config must remain inside ${scenariosDirectory}`)
        }
        const input = await loadConfigModule('scenario', realConfigPath)
        return binding.runWithScenarioConfig(args, serializeConfig(input), realConfigPath)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        exitCode: 1,
        stdout: '',
        stderr: `error: scenario config ${args[3]}: ${message}\n`,
      }
    }
  }
  return binding.run(args)
}
