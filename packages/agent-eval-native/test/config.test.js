import assert from 'node:assert/strict'
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {test} from 'vitest'
import {defineConfig as benchmark} from '../benchmark.js'
import {defineConfig as experiment} from '../experiment.js'
import {defineConfig as scenario} from '../scenario.js'
import {loadNative, platformSuffix} from '../loader.js'

test('config entrypoints call real Rust parsers', () => {
  assert.deepEqual(benchmark({name: 'baseline', description: '', models: [], capabilities: []}), {
    name: 'baseline',
    description: '',
    models: [],
    capabilities: [],
    runners: ['copilot-cli'],
  })
  assert.deepEqual(experiment({name: 'comparison', description: '', models: [], scenarios: [], treatments: []}), {
    name: 'comparison',
    description: '',
    models: [],
    scenarios: [],
    treatments: [],
    runners: ['copilot-cli'],
  })
  assert.deepEqual(scenario({prompt: 'Create a page'}), {
    prompt: 'Create a page',
    tags: [],
    checks: [],
    judges: [],
  })
})

test('callbacks and invalid data are not lost across N-API', () => {
  assert.throws(() => scenario({prompt: 'Create a page', setup() {}}), /callback/)
  assert.throws(() => scenario({prompt: ''}), /blank/)
  assert.throws(() => scenario({prompt: 'Create a page', judges: [{}]}), /TODO migrate/)
  assert.throws(() => benchmark({name: 'test', description: '', models: [], capabilities: [], attempts: 0}), /attempts/)
  assert.throws(() => scenario({prompt: 'Create a page', value: NaN}), /Invalid config number/)
})

test('platform selection distinguishes libc and rejects unsupported targets', () => {
  assert.equal(platformSuffix('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(platformSuffix('win32', 'x64'), 'win32-x64-msvc')
  assert.equal(
    platformSuffix('linux', 'arm64', {getReport: () => ({header: {glibcVersionRuntime: '2.39'}})}),
    'linux-arm64-gnu',
  )
  assert.equal(platformSuffix('linux', 'x64', {getReport: () => ({header: {}})}), 'linux-x64-musl')
  assert.throws(() => platformSuffix('linux', 'ia32'), /Unsupported native architecture/)
  assert.throws(() => platformSuffix('freebsd', 'x64'), /Unsupported native platform/)
})

test('installed optional binaries load from paths with spaces without hiding a broken local build', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'agent-eval native-'))
  try {
    const suffix = platformSuffix()
    const dependency = path.join(directory, 'node_modules', '@primer', `agent-eval-native-${suffix}`)
    mkdirSync(dependency, {recursive: true})
    writeFileSync(path.join(dependency, 'package.json'), JSON.stringify({main: 'index.node'}))
    copyFileSync(
      fileURLToPath(new URL(`../dist/agent-eval-native.${suffix}.node`, import.meta.url)),
      path.join(dependency, 'index.node'),
    )
    const entry = pathToFileURL(path.join(directory, 'index.js'))
    const binding = loadNative('agent-eval-native', entry)
    assert.deepEqual(JSON.parse(binding.parseScenarioConfig('{"prompt":"hello"}')), {
      prompt: 'hello',
      tags: [],
      checks: [],
      judges: [],
    })

    mkdirSync(path.join(directory, 'dist'))
    writeFileSync(path.join(directory, 'dist', `agent-eval-native.${suffix}.node`), 'broken native binary')
    assert.throws(() => loadNative('agent-eval-native', entry), {code: 'ERR_DLOPEN_FAILED'})
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})
