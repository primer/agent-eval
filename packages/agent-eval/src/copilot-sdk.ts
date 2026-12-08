import {parseMessage, type Message} from './copilot-cli'
import {getCopilotTelemetryEnv} from './copilot-runner'
import type {ModelVariant} from './model'
import {COPILOT_DIR, NODE_USER} from './sandbox/constants'
import type {Sandbox} from './sandbox/types'

const COPILOT_SDK_RUNNER_PATH = '/opt/agent-eval/sdk-runner/run.cjs'
const COPILOT_SDK_RUNNER_CONFIG_PATH = '/opt/agent-eval/sdk-runner/config.json'

function normalizeCopilotMessage(message: Record<string, unknown>): Record<string, unknown> {
  const normalized = {...message, parentId: message.parentId ?? ''}
  const data = (typeof message.data === 'object' && message.data !== null ? message.data : {}) as Record<
    string,
    unknown
  >
  let defaults: Record<string, unknown>

  switch (message.type) {
    case 'user.message':
      defaults = {
        content: '',
        transformedContent: '',
        attachments: [],
        supportedNativeDocumentMimeTypes: [],
        agentMode: '',
        interactionId: '',
        parentAgentTaskId: '',
      }
      break
    case 'assistant.message':
      defaults = {toolRequests: [], interactionId: '', turnId: '', requestId: ''}
      break
    case 'assistant.turn_start':
      defaults = {interactionId: ''}
      break
    case 'assistant.tool_call_delta':
      defaults = {toolName: ''}
      break
    case 'tool.execution_start':
      defaults = {arguments: {}, turnId: '', model: ''}
      break
    case 'tool.execution_complete': {
      const details = data.success ? data.result : data.error
      return {
        ...normalized,
        data: {
          interactionId: '',
          turnId: '',
          model: '',
          toolTelemetry: {},
          ...data,
          [data.success ? 'result' : 'error']: {
            ...(data.success ? {content: '', detailedContent: ''} : {message: '', code: ''}),
            ...(typeof details === 'object' && details !== null ? details : {}),
          },
        },
      }
    }
    case 'session.task_complete':
      defaults = {summary: '', success: false}
      break
    default:
      return normalized
  }

  return {...normalized, data: {...defaults, ...data}}
}

async function runCopilotSdk({
  sandbox,
  sandboxed = false,
  prompt,
  model,
  copilotToken,
}: {
  sandbox: Sandbox
  sandboxed?: boolean
  prompt: string
  model: ModelVariant
  copilotToken: string
}): Promise<Array<Message>> {
  const runnerConfigPath = sandboxed ? '/tmp/agent-eval-sdk-runner-config.json' : COPILOT_SDK_RUNNER_CONFIG_PATH
  await sandbox.writeFile(
    runnerConfigPath,
    JSON.stringify({
      copilotHome: COPILOT_DIR,
      model: model.name,
      prompt,
      ...(sandboxed ? {sandboxed: true} : {}),
      ...(model.name === 'fusion' ? {fusionTier: model.reasoningEffort} : {reasoningEffort: model.reasoningEffort}),
      timeoutMs: 60 * 60 * 1000,
    }),
  )
  const output = await sandbox.runCommand('node', [COPILOT_SDK_RUNNER_PATH, runnerConfigPath], {
    user: NODE_USER,
    env: {
      COPILOT_GITHUB_TOKEN: copilotToken,
      ...getCopilotTelemetryEnv(),
    },
  })

  return output.stdout.split('\n').flatMap(line => {
    const trimmed = line.trim()
    if (trimmed.length === 0) {
      return []
    }
    return parseMessage(normalizeCopilotMessage(JSON.parse(trimmed)))
  })
}

export {normalizeCopilotMessage, runCopilotSdk}
