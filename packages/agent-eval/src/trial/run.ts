import {AsyncLocalStorage} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import type Queue from 'p-queue'
import * as z from 'zod/mini'
import {DefaultHost, type Host} from '../host'
import {logger, debug, info, warn} from '../logger'
import {
  AGENT_BROWSER_DIR,
  AGENTS_DIR,
  CONTAINER_WORKDIR,
  COPILOT_DIR,
  NODE_USER,
  SKILLS_DIR,
  type Sandbox,
} from '../sandbox'
import {TrialSchema, type Trial} from './trial'
import {getCopilotCliModelArgs, runCopilotCli} from '../copilot-cli'
import {runCopilotSdk} from '../copilot-sdk'
import {getCopilotTelemetryEnv} from '../copilot-runner'
import {
  getJudgeModel,
  getJudgePrompt,
  getJudgeReportFilename,
  JudgeOutputSchema,
  parseJudgeReport,
  type Judge,
  type JudgeOutput,
  type JudgeResult,
} from '../judge'
import {AgentSessionSchema, getAgentSession} from '../agent'
import {CheckOutputSchema, type CheckOutput} from '../check'
import type {Message} from '../copilot-cli'

const TrialWalkthroughSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('Unavailable')}),
  z.object({type: z.literal('Screenshot'), filepath: z.string()}),
  z.object({type: z.literal('Screenshots'), screenshots: z.array(z.string())}),
  z.object({type: z.literal('Video'), filepath: z.string()}),
])

type TrialWalkthrough = z.infer<typeof TrialWalkthroughSchema>

type RunTrialOptions = {
  artifactsDirectory: string
  copilotQueue: Queue
  copilotToken: string
  host?: Host
  sandbox: Sandbox
  trial: Trial
}

const TrialAgentSchema = z.object({
  sessions: z.array(AgentSessionSchema),
})

const TrialArtifactsSchema = z.object({
  directory: z.string(),
  copilotConfigDirectory: z.string(),
  skillsConfigDirectory: z.string(),
  walkthroughDirectory: z.string(),
  workspaceDirectory: z.string(),
})

const TrialChecksSchema = z.array(CheckOutputSchema)

const TrialJudgesSchema = z.array(JudgeOutputSchema)

const RunTrialResultSchema = z.object({
  agent: TrialAgentSchema,
  artifacts: TrialArtifactsSchema,
  checks: TrialChecksSchema,
  judges: TrialJudgesSchema,
  trial: TrialSchema,
  walkthrough: TrialWalkthroughSchema,
})

type RunTrialResult = z.infer<typeof RunTrialResultSchema>

async function runTrial({
  artifactsDirectory,
  copilotQueue,
  copilotToken,
  host = DefaultHost,
  sandbox,
  trial,
}: RunTrialOptions): Promise<RunTrialResult> {
  info('Running trial: %s', trial.id)

  await setupStage.run({
    sandbox,
    trial,
  })

  const {agent} = await taskStage.run({
    copilotQueue,
    copilotToken,
    sandbox,
    trial,
  })

  const {results: judges} = await judgeStage.run({
    copilotQueue,
    copilotToken,
    sandbox,
    trial,
  })

  const {results: checks} = await verifyStage.run({
    judges,
    sandbox,
    trial,
    messages: agent.sessions.flatMap(session => session.messages),
  })

  const {walkthrough} = await captureStage.run({
    copilotQueue,
    copilotToken,
    sandbox,
    trial,
  })

  const {artifacts} = await saveStage.run({
    artifactsDirectory,
    host,
    sandbox,
    trial,
    walkthrough,
  })

  return {
    artifacts,
    agent,
    checks,
    trial,
    judges,
    walkthrough,
  }
}

type SetupStageOptions = {
  sandbox: Sandbox
  trial: Trial
}

const setupStage = {
  name: 'Setup',
  async run({sandbox, trial}: SetupStageOptions) {
    info('[%s] Running setup', trial.id)

    if (trial.scenario.setup) {
      info('[%s] Running scenario setup', trial.id)
      await trial.scenario.setup?.({
        sandbox,
      })
    }

    if (trial.setup) {
      info('[%s] Running trial setup', trial.id)
      await trial.setup({
        sandbox,
      })
    }

    if (trial.treatment.setup) {
      info('[%s] Running treatment setup', trial.id)
      await trial.treatment.setup({
        sandbox,
      })
    }
  },
}

type RunStageOptions = {
  copilotQueue: Queue
  copilotToken: string
  sandbox: Sandbox
  trial: Trial
}

/**
 * Adds a job to the Copilot queue in the caller's async context. p-queue starts
 * a waiting job from the job that frees its slot, so without binding, the job
 * would log with the logger context of another trial.
 */
function addCopilotJob<T>(copilotQueue: Queue, job: () => Promise<T>): Promise<T> {
  return copilotQueue.add(AsyncLocalStorage.bind(job))
}

const taskStage = {
  name: 'Task',
  async run({copilotQueue, copilotToken, sandbox, trial}: RunStageOptions) {
    info('[%s] Running agent', trial.id)

    const messages = await addCopilotJob(copilotQueue, async () => {
      if (trial.runner === 'copilot-sdk') {
        return runCopilotSdk({
          sandbox,
          prompt: trial.scenario.prompt,
          model: trial.model,
          copilotToken,
        })
      }

      return runCopilotCli({
        sandbox,
        prompt: trial.scenario.prompt,
        model: trial.model,
        copilotToken,
      })
    })

    return {
      agent: {
        sessions: [getAgentSession(messages)],
      },
    }
  },
}

type VerifyStageOptions = {
  judges: Array<JudgeOutput>
  messages: Array<Message>
  sandbox: Sandbox
  trial: Trial
}

const verifyStage = {
  name: 'Verify',
  async run({judges, messages, sandbox, trial}: VerifyStageOptions) {
    info('[%s] Running checks', trial.id)

    const results: Array<CheckOutput> = []

    for (const check of trial.scenario.checks) {
      const copied = new Set<string>()

      for (const {filepath, relativePath} of check.files) {
        debug('[%s] Copying check file: %s to %s', trial.id, filepath, relativePath)
        await sandbox.copy(filepath, relativePath)
        copied.add(relativePath)
      }

      if (copied.size > 0) {
        await sandbox.runCommand('chown', ['-R', NODE_USER, '--', ...Array.from(copied)], {
          user: 'root',
        })
      }

      info('[%s] Running check: %s', trial.id, check.name)

      let checkMessages: Array<Message> | undefined
      let messagesLoaded = false
      const checkRunResults = await check.run({
        logger: logger.child({
          trialId: trial.id,
          check: check.name,
        }),
        sandbox,
        getJudgeResult(name) {
          const matches = judges.filter(output => output.judge.name === name)
          if (matches.length > 1) {
            throw new Error(`Multiple judges named "${name}"`)
          }
          const result = matches[0]?.result
          return result === undefined ? undefined : structuredClone(result)
        },
        get messages() {
          if (!messagesLoaded) {
            checkMessages = structuredClone(messages)
            messagesLoaded = true
          }
          return checkMessages
        },
        set messages(value: Array<Message> | undefined) {
          checkMessages = value
          messagesLoaded = true
        },
      })

      results.push(
        ...checkRunResults.map(runResult => {
          return {
            check: {
              name: check.name,
              description: check.description,
              files: check.files,
            },
            result: runResult,
          }
        }),
      )

      if (copied.size > 0) {
        debug('[%s] Cleaning up check files: %o', trial.id, Array.from(copied))
        await sandbox.runCommand('rm', ['-rf', ...Array.from(copied)], {
          user: NODE_USER,
        })
      }
    }

    return {
      results,
    }
  },
}

async function evaluateJudge(
  {copilotQueue, copilotToken, sandbox, trial}: RunStageOptions,
  judge: Judge,
  reportPath: string,
): Promise<JudgeOutput> {
  info('[%s] Running judge: %s', trial.id, judge.name)
  const model = getJudgeModel(judge, trial)
  await using report = {
    path: reportPath,
    async [Symbol.asyncDispose]() {
      if (await sandbox.exists(this.path)) {
        debug('[%s] Cleaning up judge report: %s', trial.id, this.path)
        await sandbox.runCommand('rm', ['-rf', '--', this.path], {user: NODE_USER})
      }
    },
  }
  const prompt = getJudgePrompt(judge, report.path)
  const messages = await addCopilotJob(copilotQueue, async () => {
    return runCopilotCli({sandbox, prompt, model, copilotToken})
  })
  const session = getAgentSession(messages)

  let result: JudgeResult
  if (await sandbox.exists(report.path)) {
    result = parseJudgeReport(judge, await sandbox.readFile(report.path))
    if (result.type === 'error') {
      warn('[%s] Judge "%s" report is invalid: %s', trial.id, judge.name, result.message)
    }
  } else {
    warn('[%s] Judge "%s" did not write its report: %s', trial.id, judge.name, report.path)
    result = {type: 'unknown'}
  }

  return {judge, result, agent: {session}}
}

const judgeStage = {
  name: 'Judge',
  async run(options: RunStageOptions) {
    const {sandbox, trial} = options
    debug('Running judge stage for: %s', trial.id)

    const results: Array<JudgeOutput> = []

    if (trial.scenario.judges.length < 1) {
      return {
        results,
      }
    }

    info('[%s] Running judges', trial.id)

    for (const judge of trial.scenario.judges) {
      for (const file of judge.files) {
        debug('[%s] Copying judge file: %s to %s', trial.id, file.filepath, file.relativePath)
        await sandbox.copy(file.filepath, file.relativePath)
      }

      if (judge.files.length > 0) {
        await sandbox.runCommand(
          'chown',
          [
            '-R',
            NODE_USER,
            '--',
            ...judge.files.map(file => {
              return file.relativePath
            }),
          ],
          {
            user: 'root',
          },
        )
      }

      const output = await evaluateJudge(options, judge, getJudgeReportFilename(judge))

      for (const file of judge.files) {
        debug('[%s] Cleaning up judge file: %s', trial.id, file.relativePath)
        await sandbox.runCommand('rm', ['-rf', file.relativePath], {
          user: NODE_USER,
        })
      }

      results.push(output)
    }

    return {
      results,
    }
  },
}

const WALKTHROUGH_DIR = 'walkthrough'
const WALKTHROUGH_VIEWPORT_WIDTH = 1440
const WALKTHROUGH_VIEWPORT_HEIGHT = 900
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg'])
const AGENT_BROWSER_SKILL_NAME = 'agent-browser'
const AGENT_BROWSER_SKILL_DIRECTORY = path.posix.join(SKILLS_DIR, AGENT_BROWSER_SKILL_NAME)

type CaptureStageOptions = {
  copilotQueue: Queue
  copilotToken: string
  sandbox: Sandbox
  trial: Trial
}

const captureStage = {
  name: 'Capture',
  async run({copilotQueue, copilotToken, sandbox, trial}: CaptureStageOptions) {
    info('[%s] Capturing walkthrough', trial.id)

    const hasExistingSkill =
      (await sandbox.exists(SKILLS_DIR)) && (await sandbox.readdir(SKILLS_DIR)).includes(AGENT_BROWSER_SKILL_NAME)
    const backupDirectory = hasExistingSkill
      ? path.posix.join('/tmp', `agent-eval-browser-skill-${randomUUID()}`)
      : undefined
    if (backupDirectory) {
      await sandbox.runCommand('mv', [AGENT_BROWSER_SKILL_DIRECTORY, backupDirectory], {
        user: NODE_USER,
      })
    }

    let captureFailure: {error: unknown} | undefined
    try {
      await sandbox.runCommand(
        'cp',
        ['-R', path.posix.join(AGENT_BROWSER_DIR, 'skills/agent-browser'), AGENT_BROWSER_SKILL_DIRECTORY],
        {
          user: NODE_USER,
        },
      )
      const currentPath = await sandbox.runCommand('printenv', ['PATH'], {
        user: NODE_USER,
      })
      const capturePath = [path.posix.join(AGENT_BROWSER_DIR, 'bin'), currentPath.stdout.trimEnd()]
        .filter(value => {
          return value.length > 0
        })
        .join(':')

      const walkthroughPrompt = `Record a visual walkthrough of what you implemented so a reviewer can see it without running the code themselves.

Figure out how to start this project's server (for example by checking package.json scripts or the README) and run it in the background. Use the agent-browser CLI (already installed) to open the running app and set the browser viewport to ${WALKTHROUGH_VIEWPORT_WIDTH}x${WALKTHROUGH_VIEWPORT_HEIGHT} before capturing anything.

Before using agent-browser, run \`agent-browser skills get core\` to load its usage instructions.

Save the result inside a "${WALKTHROUGH_DIR}" directory (create it if it doesn't exist) at the root of the project:

- If what you built is a single screen, take one screenshot and save it as ${WALKTHROUGH_DIR}/screenshot.png.
- If there are a few distinct views worth showing (for example separate pages or states), take a screenshot of each, in the order a reviewer should look at them, saved as ${WALKTHROUGH_DIR}/screenshots/01.png, ${WALKTHROUGH_DIR}/screenshots/02.png, etc.
- If reviewing the change requires seeing an interactive flow across multiple steps or pages, record a short video of yourself clicking through it instead and save it as ${WALKTHROUGH_DIR}/walkthrough.webm.

After saving and verifying the walkthrough artifacts, close the agent-browser session you opened and stop the development server and any other background processes you started. Use stop_bash with the shellId returned when starting an async Bash command, and verify that it has stopped. Only clean up processes and browser sessions you started; leave unrelated processes and the saved artifacts intact. Complete this cleanup before calling task_complete so background processes do not keep the Copilot CLI running. If cleanup fails, report the failure instead of claiming completion.

Only capture the walkthrough, do not make any further code changes.`
      const walkthroughResult = await addCopilotJob(copilotQueue, async () => {
        return await sandbox.runCommand(
          '/opt/agent-eval/copilot/bin/copilot',
          [
            '--prompt',
            walkthroughPrompt,
            ...getCopilotCliModelArgs(trial.model),
            '--mode',
            'autopilot',
            '--allow-all',
            '--output-format',
            'json',
          ],
          {
            user: NODE_USER,
            env: {
              AGENT_BROWSER_EXECUTABLE_PATH: '/usr/bin/chromium',
              COPILOT_GITHUB_TOKEN: copilotToken,
              PATH: capturePath,
              ...getCopilotTelemetryEnv(),
            },
            allowNonZeroExitCode: true,
          },
        )
      })

      if (walkthroughResult.exitCode !== 0) {
        warn(
          {
            model: trial.model.name,
            exitCode: walkthroughResult.exitCode,
            stderr: walkthroughResult.stderr.trim() || undefined,
          },
          '[%s] Unable to capture walkthrough',
          trial.id,
        )
      }
    } catch (error) {
      captureFailure = {error}
    }

    let cleanupFailure: {error: unknown} | undefined
    try {
      debug('[%s] Removing walkthrough skill...', trial.id)
      await sandbox.runCommand('rm', ['-rf', AGENT_BROWSER_SKILL_DIRECTORY], {
        user: NODE_USER,
      })

      if (backupDirectory) {
        await sandbox.runCommand('mv', [backupDirectory, AGENT_BROWSER_SKILL_DIRECTORY], {
          user: NODE_USER,
        })
      }
    } catch (error) {
      cleanupFailure = {error}
    }

    if (captureFailure && cleanupFailure) {
      throw new AggregateError(
        [captureFailure.error, cleanupFailure.error],
        'Failed to capture the walkthrough and clean up its skill',
        {cause: cleanupFailure.error},
      )
    }
    if (captureFailure) {
      throw captureFailure.error
    }
    if (cleanupFailure) {
      throw cleanupFailure.error
    }

    let walkthrough: TrialWalkthrough = {
      type: 'Unavailable',
    }

    if (await sandbox.exists(path.posix.join(WALKTHROUGH_DIR, 'screenshot.png'))) {
      walkthrough = {
        type: 'Screenshot',
        filepath: path.posix.join(WALKTHROUGH_DIR, 'screenshot.png'),
      }
    } else if (await sandbox.exists(path.posix.join(WALKTHROUGH_DIR, 'screenshots'))) {
      const entries = await sandbox.readdir(path.posix.join(WALKTHROUGH_DIR, 'screenshots'))
      const screenshots = entries
        .filter(filename => {
          return IMAGE_EXTENSIONS.has(path.extname(filename).toLowerCase())
        })
        .toSorted((a, b) => {
          return a.localeCompare(b, undefined, {numeric: true, sensitivity: 'base'})
        })

      if (screenshots.length > 0) {
        walkthrough = {
          type: 'Screenshots',
          screenshots: screenshots.map(filename => {
            return path.posix.join(WALKTHROUGH_DIR, 'screenshots', filename)
          }),
        }
      }
    } else if (await sandbox.exists(path.posix.join(WALKTHROUGH_DIR, 'walkthrough.webm'))) {
      walkthrough = {
        type: 'Video',
        filepath: path.posix.join(WALKTHROUGH_DIR, 'walkthrough.webm'),
      }
    }

    return {
      walkthrough,
    }
  },
}

type SaveStageOptions = {
  artifactsDirectory: string
  host: Host
  sandbox: Sandbox
  trial: Trial
  walkthrough: TrialWalkthrough
}

const saveStage = {
  name: 'Save',
  async run({artifactsDirectory, host, sandbox, trial, walkthrough}: SaveStageOptions) {
    info('[%s] Saving trial results', trial.id)

    const artifactDirectory = path.join(artifactsDirectory, trial.id)
    const workspaceDirectory = path.join(artifactDirectory, 'workspace')
    const walkthroughDirectory = path.join(artifactDirectory, 'walkthrough')
    const copilotConfigDirectory = path.join(artifactDirectory, '.copilot')
    const skillsConfigDirectory = path.join(artifactDirectory, '.agents')

    if (host.fs.existsSync(artifactDirectory)) {
      debug('[%s] Cleaning up artifact directory: %s', trial.id, artifactDirectory)
      await host.fs.promises.rm(artifactDirectory, {recursive: true, force: true})
    }

    debug('[%s] Creating artifact directory: %s', trial.id, artifactDirectory)
    await host.fs.promises.mkdir(artifactDirectory, {recursive: true})

    debug('[%s] Creating workspace directory: %s', trial.id, workspaceDirectory)
    await host.fs.promises.mkdir(workspaceDirectory, {recursive: true})

    info('[%s] Downloading artifacts to: %s', trial.id, artifactDirectory)

    debug('[%s] Downloading agent workspace to: %s', trial.id, workspaceDirectory)
    const judgeFiles = Array.from(
      new Set(
        trial.scenario.judges.flatMap(judge => {
          return judge.files.map(file => {
            return file.relativePath
          })
        }),
      ),
    )
    await sandbox.download(CONTAINER_WORKDIR, workspaceDirectory, {
      ignore(name) {
        const relativePath = (path.isAbsolute(name) ? path.relative(workspaceDirectory, name) : name)
          .split(path.sep)
          .join(path.posix.sep)
        if (
          judgeFiles.some(judgeFileRelativePath => {
            return (
              relativePath === judgeFileRelativePath ||
              relativePath.startsWith(`${judgeFileRelativePath}/`) ||
              judgeFileRelativePath.startsWith(`${relativePath}/`)
            )
          })
        ) {
          return false
        }
        return (
          name.includes('node_modules') ||
          name.includes('.next') ||
          name.includes('.turbo') ||
          name.includes('dist') ||
          name.includes(WALKTHROUGH_DIR)
        )
      },
    })

    debug('[%s] Downloading copilot config to: %s', trial.id, copilotConfigDirectory)
    await sandbox.download(COPILOT_DIR, copilotConfigDirectory)

    debug('[%s] Downloading skills config to: %s', trial.id, skillsConfigDirectory)
    await sandbox.download(AGENTS_DIR, skillsConfigDirectory)

    if (walkthrough.type !== 'Unavailable') {
      await host.fs.promises.mkdir(walkthroughDirectory, {
        recursive: true,
      })

      await sandbox.download(WALKTHROUGH_DIR, walkthroughDirectory)
    }

    return {
      artifacts: {
        directory: artifactDirectory,
        copilotConfigDirectory,
        skillsConfigDirectory,
        walkthroughDirectory,
        workspaceDirectory,
      },
    }
  },
}

export {
  TrialAgentSchema,
  TrialArtifactsSchema,
  TrialChecksSchema,
  TrialJudgesSchema,
  TrialWalkthroughSchema,
  runTrial,
  RunTrialResultSchema,
}
export type {RunTrialResult}
