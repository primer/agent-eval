import fs from 'node:fs/promises'
import {parseCopilotSdkRunnerConfig, runCopilotSdkSession} from './copilot-sdk-runner'

async function main() {
  const configPath = process.argv[2]
  if (configPath === undefined) {
    throw new Error('A Copilot SDK runner config path is required')
  }
  const config = parseCopilotSdkRunnerConfig(JSON.parse(await fs.readFile(configPath, 'utf8')))

  await runCopilotSdkSession({
    config,
    cwd: process.cwd(),
    gitHubToken: process.env.COPILOT_GITHUB_TOKEN,
    writeLine(line) {
      console.log(line)
    },
  })
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
  process.exit(1)
})
