import {randomUUID} from 'node:crypto'
import * as z from 'zod/mini'
import {
  DefaultAgentPolicy,
  getCopilotCliPermissionArgs,
  getCopilotSandboxSettings,
  type AgentPolicy,
  type EnabledAgentSandboxPolicy,
} from './agent-policy'
import {getCopilotTelemetryEnv} from './copilot-runner'
import type {ModelVariant} from './model'
import {COPILOT_DIR, COPILOT_SETTINGS_PATH, NODE_USER} from './sandbox/constants'
import type {Sandbox} from './sandbox/types'

const ToolArgumentsSchema = z.union([z.string(), z.record(z.string(), z.unknown())])

const ToolRequestSchema = z.object({
  toolCallId: z.string(),
  name: z.string(),
  arguments: ToolArgumentsSchema,
  type: z.enum(['function', 'custom']),
  intentionSummary: z.optional(z.string()),
  toolTitle: z.optional(z.string()),
})

const ToolResultSchema = z.object({
  content: z.string(),
  detailedContent: z.string(),
})

const ToolErrorSchema = z.object({
  message: z.string(),
  code: z.string(),
})

const ToolTelemetrySchema = z.object({
  properties: z.optional(z.record(z.string(), z.string())),
  metrics: z.optional(z.record(z.string(), z.number())),
  restrictedProperties: z.optional(z.record(z.string(), z.string())),
})

const ServerSchema = z.object({
  name: z.string(),
  status: z.string(),
  source: z.optional(z.string()),
})

const SkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  source: z.string(),
  userInvocable: z.boolean(),
  enabled: z.boolean(),
  path: z.string(),
})

const EventFieldsSchema = {
  id: z.string(),
  timestamp: z.string(),
  parentId: z.string(),
  agentId: z.optional(z.string()),
}

const EphemeralEventFieldsSchema = {
  ...EventFieldsSchema,
  ephemeral: z.boolean(),
}

const SessionMcpServerStatusChangedMessageSchema = z.object({
  type: z.literal('session.mcp_server_status_changed'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    serverName: z.string(),
    status: z.string(),
  }),
})

const SessionMcpServersLoadedMessageSchema = z.object({
  type: z.literal('session.mcp_servers_loaded'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    servers: z.array(ServerSchema),
  }),
})

const SessionSkillsLoadedMessageSchema = z.object({
  type: z.literal('session.skills_loaded'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    skills: z.array(SkillSchema),
  }),
})

const SessionToolsUpdatedMessageSchema = z.object({
  type: z.literal('session.tools_updated'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    model: z.string(),
  }),
})

const ModelCallStartMessageSchema = z.object({
  type: z.literal('model.call_start'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    turnId: z.string(),
    model: z.string(),
  }),
})

const ModelMessageSchema = z.looseObject({
  type: z.literal('model.message'),
  ...EphemeralEventFieldsSchema,
  data: z.looseObject({
    message: z.looseObject({
      role: z.string(),
      outputTokens: z.optional(z.number()),
    }),
  }),
})

const UserMessageSchema = z.object({
  type: z.literal('user.message'),
  ...EventFieldsSchema,
  data: z.object({
    content: z.string(),
    transformedContent: z.string(),
    attachments: z.optional(z.array(z.unknown())),
    supportedNativeDocumentMimeTypes: z.array(z.string()),
    agentMode: z.optional(z.string()),
    source: z.optional(z.string()),
    delivery: z.optional(z.string()),
    interactionId: z.string(),
    turnId: z.optional(z.string()),
    parentAgentTaskId: z.string(),
  }),
})

const AssistantTurnStartMessageSchema = z.object({
  type: z.literal('assistant.turn_start'),
  ...EventFieldsSchema,
  data: z.object({
    turnId: z.string(),
    interactionId: z.string(),
  }),
})

const AssistantMessageStartMessageSchema = z.object({
  type: z.literal('assistant.message_start'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    messageId: z.string(),
    phase: z.optional(z.string()),
  }),
})

const AssistantMessageDeltaMessageSchema = z.object({
  type: z.literal('assistant.message_delta'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    messageId: z.string(),
    deltaContent: z.string(),
  }),
})

const AssistantMessageSchema = z.object({
  type: z.literal('assistant.message'),
  ...EventFieldsSchema,
  data: z.object({
    messageId: z.string(),
    content: z.string(),
    toolRequests: z.array(ToolRequestSchema),
    interactionId: z.string(),
    turnId: z.string(),
    reasoningOpaque: z.optional(z.string()),
    encryptedContent: z.optional(z.string()),
    phase: z.optional(z.string()),
    outputTokens: z.optional(z.number()),
    requestId: z.optional(z.string()),
  }),
})

const AssistantUsageMessageSchema = z.object({
  type: z.literal('assistant.usage'),
  ...EphemeralEventFieldsSchema,
  data: z.looseObject({
    model: z.string(),
    outputTokens: z.optional(z.number()),
  }),
})

const AssistantReasoningMessageSchema = z.object({
  type: z.literal('assistant.reasoning'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    reasoningId: z.string(),
    content: z.string(),
  }),
})

const AssistantReasoningDeltaMessageSchema = z.object({
  type: z.literal('assistant.reasoning_delta'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    reasoningId: z.string(),
    deltaContent: z.string(),
  }),
})

const AssistantToolCallDeltaMessageSchema = z.object({
  type: z.literal('assistant.tool_call_delta'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    toolCallId: z.string(),
    toolName: z.string(),
    inputDelta: z.string(),
  }),
})

const ToolExecutionStartMessageSchema = z.object({
  type: z.literal('tool.execution_start'),
  ...EventFieldsSchema,
  data: z.object({
    toolCallId: z.string(),
    toolName: z.string(),
    arguments: ToolArgumentsSchema,
    turnId: z.string(),
    model: z.string(),
  }),
})

const ToolExecutionCompleteMessageSchema = z.object({
  type: z.literal('tool.execution_complete'),
  ...EventFieldsSchema,
  data: z.discriminatedUnion('success', [
    z.object({
      toolCallId: z.string(),
      model: z.string(),
      interactionId: z.string(),
      turnId: z.string(),
      success: z.literal(true),
      result: ToolResultSchema,
      toolTelemetry: ToolTelemetrySchema,
    }),
    z.object({
      toolCallId: z.string(),
      model: z.string(),
      interactionId: z.string(),
      turnId: z.string(),
      success: z.literal(false),
      error: ToolErrorSchema,
      toolTelemetry: ToolTelemetrySchema,
    }),
  ]),
})

const AssistantTurnEndMessageSchema = z.object({
  type: z.literal('assistant.turn_end'),
  ...EventFieldsSchema,
  data: z.object({
    turnId: z.string(),
  }),
})

const AssistantIdleMessageSchema = z.object({
  type: z.literal('assistant.idle'),
  ...EphemeralEventFieldsSchema,
  data: z.object({}),
})

const SessionUsageCheckpointMessageSchema = z.object({
  type: z.literal('session.usage_checkpoint'),
  ...EventFieldsSchema,
  data: z.object({
    totalNanoAiu: z.number(),
    totalPremiumRequests: z.optional(z.number()),
    modelCacheState: z.optional(
      z.array(
        z.object({
          modelId: z.string(),
          cacheExpiresAt: z.string(),
          cacheTtlSeconds: z.number(),
        }),
      ),
    ),
  }),
})

const SessionShutdownMessageSchema = z.looseObject({
  type: z.literal('session.shutdown'),
  ...EventFieldsSchema,
  data: z.looseObject({
    totalNanoAiu: z.optional(z.number()),
  }),
})

const SessionInfoMessageSchema = z.object({
  type: z.literal('session.info'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    infoType: z.string(),
    message: z.string(),
  }),
})

const SessionBackgroundTasksChangedMessageSchema = z.object({
  type: z.literal('session.background_tasks_changed'),
  ...EphemeralEventFieldsSchema,
  data: z.record(z.string(), z.unknown()),
})

const ToolExecutionPartialResultMessageSchema = z.object({
  type: z.literal('tool.execution_partial_result'),
  ...EphemeralEventFieldsSchema,
  data: z.object({
    toolCallId: z.string(),
    partialOutput: z.string(),
  }),
})

const SessionTaskCompleteMessageSchema = z.object({
  type: z.literal('session.task_complete'),
  ...EventFieldsSchema,
  data: z.object({
    summary: z.string(),
    success: z.boolean(),
  }),
})

const ResultMessageSchema = z.object({
  type: z.literal('result'),
  timestamp: z.string(),
  sessionId: z.string(),
  exitCode: z.number(),
  usage: z.object({
    outputTokens: z.optional(z.number()),
    premiumRequests: z.number(),
    totalApiDurationMs: z.number(),
    sessionDurationMs: z.number(),
    codeChanges: z.object({
      linesAdded: z.number(),
      linesRemoved: z.number(),
      filesModified: z.array(z.string()),
    }),
  }),
})

type ResultMessage = z.infer<typeof ResultMessageSchema>

const KnownMessageSchema = z.discriminatedUnion('type', [
  SessionMcpServerStatusChangedMessageSchema,
  SessionMcpServersLoadedMessageSchema,
  SessionSkillsLoadedMessageSchema,
  SessionToolsUpdatedMessageSchema,
  ModelCallStartMessageSchema,
  ModelMessageSchema,
  UserMessageSchema,
  AssistantTurnStartMessageSchema,
  AssistantMessageStartMessageSchema,
  AssistantMessageDeltaMessageSchema,
  AssistantMessageSchema,
  AssistantUsageMessageSchema,
  AssistantReasoningMessageSchema,
  AssistantReasoningDeltaMessageSchema,
  AssistantToolCallDeltaMessageSchema,
  ToolExecutionStartMessageSchema,
  ToolExecutionCompleteMessageSchema,
  AssistantTurnEndMessageSchema,
  AssistantIdleMessageSchema,
  SessionUsageCheckpointMessageSchema,
  SessionShutdownMessageSchema,
  SessionInfoMessageSchema,
  SessionBackgroundTasksChangedMessageSchema,
  ToolExecutionPartialResultMessageSchema,
  SessionTaskCompleteMessageSchema,
  ResultMessageSchema,
])

const KNOWN_MESSAGE_TYPES = new Set([
  'session.mcp_server_status_changed',
  'session.mcp_servers_loaded',
  'session.skills_loaded',
  'session.tools_updated',
  'model.call_start',
  'model.message',
  'user.message',
  'assistant.turn_start',
  'assistant.message_start',
  'assistant.message_delta',
  'assistant.message',
  'assistant.usage',
  'assistant.reasoning',
  'assistant.reasoning_delta',
  'assistant.tool_call_delta',
  'tool.execution_start',
  'tool.execution_complete',
  'assistant.turn_end',
  'assistant.idle',
  'session.usage_checkpoint',
  'session.shutdown',
  'session.info',
  'session.background_tasks_changed',
  'tool.execution_partial_result',
  'session.task_complete',
  'result',
])

declare const unknownMessageType: unique symbol
type UnknownMessageType = string & {readonly [unknownMessageType]: true}

const UnknownMessageSchema = z.looseObject({
  type: z.custom<UnknownMessageType, string>(
    type => typeof type === 'string' && !KNOWN_MESSAGE_TYPES.has(type),
    'Expected an unknown message type',
  ),
})

const MessageSchema = z.union([KnownMessageSchema, UnknownMessageSchema])

type KnownMessage = z.infer<typeof KnownMessageSchema>
type UnknownMessage = z.infer<typeof UnknownMessageSchema>
type Message = z.infer<typeof MessageSchema>

function isMessageType<T extends KnownMessage['type']>(
  message: Message,
  type: T,
): message is Extract<KnownMessage, {type: T}> {
  return message.type === type
}

function parseMessage(message: unknown) {
  return MessageSchema.parse(message, {reportInput: true})
}

const UsageOutputSchema = z.object({
  modelMetrics: z.record(
    z.string(),
    z.object({
      usage: z.object({
        outputTokens: z.number().check(z.int(), z.gte(0)),
      }),
    }),
  ),
})

const CopilotSettingsSchema = z.looseObject({
  sandbox: z.optional(z.looseObject({})),
})

/**
 * Applies the sandbox policy to Copilot's user settings for one invocation and
 * returns a function that restores the previous settings, so later Copilot
 * invocations, such as judges, are not sandboxed.
 */
async function applyCopilotCliSandboxSettings(
  sandbox: Sandbox,
  policy: EnabledAgentSandboxPolicy,
): Promise<() => Promise<void>> {
  const previous = (await sandbox.exists(COPILOT_SETTINGS_PATH)) ? await sandbox.readFile(COPILOT_SETTINGS_PATH) : null
  const settings = previous === null || previous.trim() === '' ? {} : CopilotSettingsSchema.parse(JSON.parse(previous))
  await sandbox.writeFile(
    COPILOT_SETTINGS_PATH,
    JSON.stringify({...settings, sandbox: {...settings.sandbox, ...getCopilotSandboxSettings(policy)}}, null, 2),
  )

  return async () => {
    if (previous === null) {
      await sandbox.runCommand('rm', ['-f', '--', COPILOT_SETTINGS_PATH], {user: NODE_USER})
    } else {
      await sandbox.writeFile(COPILOT_SETTINGS_PATH, previous)
    }
  }
}

async function runCopilotCli({
  sandbox,
  prompt,
  model,
  copilotToken,
  agent = DefaultAgentPolicy,
}: {
  sandbox: Sandbox
  prompt: string
  model: ModelVariant
  copilotToken: string
  agent?: AgentPolicy
}): Promise<Array<Message>> {
  const usagePath = `${COPILOT_DIR}/usage-${randomUUID()}.json`
  const restoreSettings =
    agent.sandbox.type === 'Enabled' ? await applyCopilotCliSandboxSettings(sandbox, agent.sandbox) : undefined
  try {
    const output = await sandbox.runCommand(
      '/opt/agent-eval/copilot/bin/copilot',
      [
        '--prompt',
        prompt,
        '--model',
        model.name,
        model.name === 'fusion' ? '--fusion-tier' : '--reasoning-effort',
        model.reasoningEffort,
        '--mode',
        'autopilot',
        ...getCopilotCliPermissionArgs(agent.permissions),
        // An explicit flag makes sandboxed commands fail instead of silently running unsandboxed.
        ...(agent.sandbox.type === 'Enabled' ? ['--sandbox'] : []),
        '--output-format',
        'json',
        '--usage-output-file',
        usagePath,
      ],
      {
        user: NODE_USER,
        env: {COPILOT_GITHUB_TOKEN: copilotToken, ...getCopilotTelemetryEnv()},
      },
    )
    const usage = UsageOutputSchema.parse(JSON.parse(await sandbox.readFile(usagePath)))
    const outputTokens = Object.values(usage.modelMetrics).reduce((total, metric) => {
      return total + metric.usage.outputTokens
    }, 0)

    return output.stdout.split('\n').flatMap(line => {
      const trimmed = line.trim()
      if (trimmed.length === 0) {
        return []
      }
      const message = parseMessage(JSON.parse(trimmed))
      return isMessageType(message, 'result') ? {...message, usage: {...message.usage, outputTokens}} : message
    })
  } finally {
    await sandbox.runCommand('rm', ['-f', '--', usagePath], {user: NODE_USER})
    await restoreSettings?.()
  }
}

export {
  MessageSchema,
  KnownMessageSchema,
  KNOWN_MESSAGE_TYPES,
  ResultMessageSchema,
  SessionTaskCompleteMessageSchema,
  ToolExecutionCompleteMessageSchema,
  ToolExecutionPartialResultMessageSchema,
  ToolExecutionStartMessageSchema,
  UnknownMessageSchema,
  isMessageType,
  parseMessage,
  runCopilotCli,
}
export type {KnownMessage, Message, ResultMessage, UnknownMessage, UnknownMessageType}
