import {expectTypeOf, test} from 'vitest'
import {run} from '../index.js'

test('CLI output preserves separate streams and a numeric exit code', () => {
  expectTypeOf(run).parameter(0).toEqualTypeOf<Array<string>>()
  expectTypeOf(run).returns.toEqualTypeOf<Promise<{exitCode: number; stdout: string; stderr: string}>>()
  // @ts-expect-error CLI arguments must be strings.
  run([1])
})
