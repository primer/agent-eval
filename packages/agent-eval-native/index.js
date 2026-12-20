import {loadNative} from './loader.js'

let binding

function parse(method, input) {
  binding ??= loadNative('agent-eval-native', import.meta.url)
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
  return JSON.parse(binding[method](json))
}

export function parseBenchmarkConfig(input) {
  return parse('parseBenchmarkConfig', input)
}

export function parseExperimentConfig(input) {
  return parse('parseExperimentConfig', input)
}

export function parseScenarioConfig(input) {
  return parse('parseScenarioConfig', input)
}
