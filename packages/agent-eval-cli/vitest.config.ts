import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {name: 'agent-eval-cli', environment: 'node', include: ['test/*.test.js']},
})
