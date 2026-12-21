#!/usr/bin/env node
import {run} from '../index.js'

try {
  const {exitCode, stdout, stderr} = await run(process.argv.slice(2))
  process.stdout.write(stdout)
  process.stderr.write(stderr)
  process.exitCode = exitCode
} catch (err) {
  console.error(err)
  process.exitCode = 1
}
