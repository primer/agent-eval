import {defineConfig} from '@primer/agent-eval/scenario'
import type {JsonTestResults} from 'vitest/node'

export default defineConfig({
  image: 'agent-eval/scenarios/001-agent-uses-button-from-primer:local',
  // agent-eval copies the scenario over the image, which restores the original
  // package.json, so apply the install script's package changes again
  async setup({sandbox}) {
    const manifest = JSON.parse(await sandbox.readFile('package.json'))
    manifest.name = 'example'
    delete manifest.devDependencies?.['@primer/agent-eval']
    await sandbox.writeFile('package.json', `${JSON.stringify(manifest, null, 2)}\n`)
    const lockfile = JSON.parse(await sandbox.readFile('package-lock.json'))
    lockfile.name = 'example'
    lockfile.packages[''].name = 'example'
    await sandbox.writeFile('package-lock.json', `${JSON.stringify(lockfile, null, 2)}\n`)
  },
  description: 'Evaluate whether the agent uses a primary Primer button with the requested label.',
  prompt: `Update the index page to use a primary button with the text 'Submit'`,
  tags: ['baseline', 'button', 'component', 'nextjs', 'primer'],
  checks: [
    {
      name: 'node-tests',
      files: ['vitest.config.scenario.ts', 'scenario.test.ts'],
      async run({sandbox}) {
        const commandResult = await sandbox.runCommand(
          'npx',
          ['vitest', 'run', '--config', 'vitest.config.scenario.ts'],
          {allowNonZeroExitCode: true},
        )
        if (commandResult.exitCode !== 0 && commandResult.exitCode !== 1) {
          throw new Error(`Vitest failed with exit code ${commandResult.exitCode}: ${commandResult.stderr}`)
        }
        const contents = await sandbox.readFile('vitest-scenario-report.json')
        const json: JsonTestResults = JSON.parse(contents)
        if (commandResult.exitCode !== 0 && json.numFailedTests === 0) {
          throw new Error(`Vitest failed without reporting failed tests: ${commandResult.stderr}`)
        }
        return {
          outcomes: json.testResults.flatMap(({assertionResults}) => {
            return assertionResults.map(assertion => {
              return {
                type: 'outcome',
                id: assertion.fullName,
                status: assertion.status === 'passed' ? 'passed' : assertion.status === 'failed' ? 'failed' : 'skipped',
              }
            })
          }),
        }
      },
    },
  ],
})
