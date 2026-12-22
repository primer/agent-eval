import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'vitest'
import {run} from '../index.js'

test('the CLI binding returns help without terminating Node', async () => {
  const output = await run(['--help'])
  assert.equal(output.exitCode, 0)
  assert.match(output.stdout, /Experimental Rust/)
  assert.equal(output.stderr, '')
  assert.equal((await run(['experiment', 'run', 'example'])).exitCode, 1)
})

test('the executable loads named and default config modules', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'agent-eval-rust-modules-'))
  try {
    const executable = fileURLToPath(new URL('../bin/agent-eval.js', import.meta.url))
    const named = path.join(directory, 'scenario.mjs')
    writeFileSync(named, 'export const scenario = {prompt: "Create a page"}')
    const namedOutput = spawnSync(process.execPath, [executable, 'config', 'scenario', named], {
      encoding: 'utf8',
    })
    assert.equal(namedOutput.status, 0, namedOutput.stderr)
    assert.deepEqual(JSON.parse(namedOutput.stdout), {
      prompt: 'Create a page',
      tags: [],
      checks: [],
      judges: [],
    })

    const defaultExport = path.join(directory, 'experiment.cjs')
    writeFileSync(
      defaultExport,
      'module.exports = {name: "comparison", description: "", models: [], scenarios: [], treatments: []}',
    )
    const defaultOutput = spawnSync(process.execPath, [executable, 'config', 'experiment', defaultExport], {
      encoding: 'utf8',
    })
    assert.equal(defaultOutput.status, 0, defaultOutput.stderr)
    assert.deepEqual(JSON.parse(defaultOutput.stdout), {
      name: 'comparison',
      description: '',
      models: [],
      scenarios: [],
      treatments: [],
      runners: ['copilot-cli'],
    })

    const typescript = path.join(directory, 'scenario.ts')
    writeFileSync(typescript, 'export default {prompt: "Create from TypeScript"}')
    const typescriptOutput = spawnSync(process.execPath, [executable, 'config', 'scenario', typescript], {
      encoding: 'utf8',
    })
    assert.equal(typescriptOutput.status, 0, typescriptOutput.stderr)
    assert.deepEqual(JSON.parse(typescriptOutput.stdout), {
      prompt: 'Create from TypeScript',
      tags: [],
      checks: [],
      judges: [],
    })

    const missing = path.join(directory, 'scenario.js')
    writeFileSync(missing, 'export const unrelated = {}')
    const missingOutput = spawnSync(process.execPath, [executable, 'config', 'scenario', missing], {
      encoding: 'utf8',
    })
    assert.equal(missingOutput.status, 1)
    assert.match(missingOutput.stderr, /does not export scenario or default/)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('the executable parses configs and preserves failure exit codes', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'agent-eval-rust-'))
  try {
    const file = path.join(directory, 'scenario.json')
    writeFileSync(file, JSON.stringify({prompt: 'Create a page'}))
    const executable = new URL('../bin/agent-eval.js', import.meta.url)
    const valid = spawnSync(process.execPath, [fileURLToPath(executable), 'config', 'scenario', file], {
      encoding: 'utf8',
    })
    assert.equal(valid.status, 0, valid.stderr)
    assert.deepEqual(JSON.parse(valid.stdout), {prompt: 'Create a page', tags: [], checks: [], judges: []})
    writeFileSync(file, '{"prompt":""}')
    const invalid = spawnSync(process.execPath, [fileURLToPath(executable), 'config', 'scenario', file], {
      encoding: 'utf8',
    })
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /prompt.*blank/)
    assert.equal(invalid.stdout, '')
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('scenario image builds load TypeScript scenario modules through Node', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'agent-eval-scenario-module-'))
  try {
    const scenarioDirectory = path.join(directory, 'demo')
    const configPath = path.join(scenarioDirectory, 'scenario.config.ts')
    mkdirSync(scenarioDirectory)
    writeFileSync(configPath, 'export default {prompt: "Build image", image: {dockerfile: "missing"}}')

    const output = await run(['scenario', 'image', 'build', 'demo', '--scenarios', directory])
    assert.equal(output.exitCode, 1)
    assert.equal(output.stdout, '')
    assert.match(output.stderr, /demo.*Dockerfile|Dockerfile.*demo/)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('scenario image builds reject config modules outside the scenarios directory', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'agent-eval-scenario-escape-'))
  try {
    const scenariosDirectory = path.join(directory, 'scenarios')
    const outsideDirectory = path.join(directory, 'outside')
    const markerPath = path.join(directory, 'module-was-loaded')
    mkdirSync(scenariosDirectory)
    mkdirSync(outsideDirectory)
    writeFileSync(
      path.join(outsideDirectory, 'scenario.config.cjs'),
      `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'loaded'); module.exports = {prompt: 'outside'}`,
    )

    const output = await run([
      'scenario',
      'image',
      'build',
      '../outside',
      '--scenarios',
      scenariosDirectory,
    ])
    assert.equal(output.exitCode, 1)
    assert.equal(output.stdout, '')
    assert.match(output.stderr, /Invalid scenario name/)
    assert.equal(existsSync(markerPath), false)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})
