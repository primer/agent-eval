import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'vitest'
import {run} from '../index.js'

test('the CLI binding returns help without terminating Node', () => {
  const output = run(['--help'])
  assert.equal(output.exitCode, 0)
  assert.match(output.stdout, /Experimental Rust/)
  assert.equal(output.stderr, '')
  assert.equal(run(['experiment', 'run', 'example']).exitCode, 1)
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
