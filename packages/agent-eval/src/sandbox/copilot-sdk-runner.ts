import {approveAll, CopilotClient, type CreateSessionOptions, RuntimeConnection} from '@microsoft/copilot-sdk'
import * as z from 'zod/mini'

/**
 * Path to the Copilot CLI installed in the tools image.
 */
const COPILOT_CLI_PATH = '/opt/agent-eval/copilot/bin/copilot'

const CopilotSdkRunnerConfigSchema = z.strictObject({
  copilotHome: z.string(),
  model: z.string(),
  prompt: z.string(),
  reasoningEffort: z.optional(z.string()),
  fusionTier: z.optional(z.enum(['standard', 'high', 'max'])),
  timeoutMs: z.number().check(z.positive()),
})

type CopilotSdkRunnerConfig = z.infer<typeof CopilotSdkRunnerConfigSchema>

function parseCopilotSdkRunnerConfig(input: unknown): CopilotSdkRunnerConfig {
  return CopilotSdkRunnerConfigSchema.parse(input)
}

type CodeChanges = {
  linesAdded: number
  linesRemoved: number
  filesModified: Array<string>
}

/**
 * Runs one Copilot SDK session and writes its events, followed by a `result`
 * event, as JSON lines.
 */
async function runCopilotSdkSession({
  config,
  cwd,
  gitHubToken,
  writeLine,
}: {
  config: CopilotSdkRunnerConfig
  cwd: string
  gitHubToken: string | undefined
  writeLine: (line: string) => void
}): Promise<void> {
  function emit(event: {type: string; parentId?: string | null}) {
    writeLine(
      JSON.stringify({
        ...event,
        parentId: event.parentId ?? '',
      }),
    )
  }

  const startedAt = Date.now()
  let sessionId: string
  let totalApiDurationMs = 0
  let codeChanges: CodeChanges = {
    linesAdded: 0,
    linesRemoved: 0,
    filesModified: [],
  }

  const client = new CopilotClient({
    mode: 'coding-agent',
    runtime: RuntimeConnection.forSpawnedStdio({
      path: COPILOT_CLI_PATH,
      workingDirectory: cwd,
      baseDirectory: config.copilotHome,
    }),
    github: {
      token: gitHubToken,
      useLoggedInUser: false,
    },
    observability: {
      logLevel: 'none',
    },
  })

  try {
    await client.start()
    const sessionConfig: CreateSessionOptions = {
      model: config.model,
      permissions: {
        onRequest: approveAll,
      },
    }
    if (config.reasoningEffort !== undefined) {
      sessionConfig.inference = {
        reasoningEffort: config.reasoningEffort,
      }
    }
    if (config.fusionTier !== undefined) {
      sessionConfig.github = {
        capi: {
          fusionTier: config.fusionTier,
        },
      }
    }

    const session = await client.createSession(sessionConfig)
    sessionId = session.sessionId
    session.on(event => {
      if (event.type === 'assistant.usage') {
        totalApiDurationMs += event.data.duration ?? 0
      }
      if (event.type === 'session.shutdown') {
        totalApiDurationMs = event.data.totalApiDurationMs ?? totalApiDurationMs
        codeChanges = event.data.codeChanges ?? codeChanges
      }
      emit(event)
    })

    await session.sendAndWait(
      {
        prompt: config.prompt,
        agentMode: 'autopilot',
      },
      config.timeoutMs,
    )
    await session.disconnect()
  } catch (error) {
    await client.stop()
    throw error
  }

  const errors = await client.stop()
  if (errors.length > 0) {
    throw new Error(
      errors
        .map(error => {
          return error.message
        })
        .join('\n'),
    )
  }

  const result = {
    type: 'result',
    timestamp: new Date().toISOString(),
    sessionId,
    exitCode: 0,
    usage: {
      premiumRequests: 0,
      totalApiDurationMs,
      sessionDurationMs: Date.now() - startedAt,
      codeChanges,
    },
  }
  emit(result)
}

export {COPILOT_CLI_PATH, parseCopilotSdkRunnerConfig, runCopilotSdkSession}
export type {CopilotSdkRunnerConfig}
