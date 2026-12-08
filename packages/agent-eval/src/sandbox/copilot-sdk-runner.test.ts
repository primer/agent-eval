import {approveAll, type CopilotClientOptions, type CreateSessionOptions} from '@microsoft/copilot-sdk'
import {expect, test, vi} from 'vitest'
import {getAgentSession} from '../agent'
import {parseMessage} from '../copilot-cli'
import {normalizeCopilotMessage} from '../copilot-sdk'
import {COPILOT_DIR} from './constants'
import {parseCopilotSdkRunnerConfig, runCopilotSdkSession} from './copilot-sdk-runner'
import {CopilotSandboxPolicyError} from './copilot-sandbox-error'

type FakeSdk = {
  clientOptions: Array<CopilotClientOptions>
  sessionConfigs: Array<CreateSessionOptions>
  prompts: Array<{
    options: unknown
    timeout: number | undefined
  }>
  events: Array<object>
  sendError: Error | null
  hostSupported: boolean
  sandboxDisabled: boolean
  disconnected: boolean
  stopped: boolean
}

const sdk = vi.hoisted(() => {
  return {
    current: null as FakeSdk | null,
  }
})

function getFakeSdk(): FakeSdk {
  if (sdk.current === null) {
    throw new Error('The fake Copilot SDK is not set up')
  }
  return sdk.current
}

vi.mock('@microsoft/copilot-sdk', async importOriginal => {
  const actual = await importOriginal<typeof import('@microsoft/copilot-sdk')>()

  class CopilotClient {
    constructor(options: CopilotClientOptions) {
      getFakeSdk().clientOptions.push(options)
    }

    async start() {
      return undefined
    }

    rpc = {
      sandbox: {
        async getHostSupport() {
          const {hostSupported} = getFakeSdk()
          return {
            supported: hostSupported,
            reason: hostSupported ? undefined : 'unsupported',
          }
        },
      },
    }

    async createSession(config: CreateSessionOptions) {
      const fake = getFakeSdk()
      fake.sessionConfigs.push(config)
      return {
        sessionId: 'session',
        rpc: {
          sandbox: {
            async getState() {
              const {sandboxDisabled} = getFakeSdk()
              return {
                config: {enabled: !sandboxDisabled, allowBypass: sandboxDisabled},
                disabledForSession: sandboxDisabled,
              }
            },
          },
        },
        on(callback: (event: object) => void) {
          for (const event of fake.events) {
            callback(event)
          }
        },
        async sendAndWait(options: unknown, timeout?: number) {
          fake.prompts.push({
            options,
            timeout,
          })
          if (fake.sendError !== null) {
            throw fake.sendError
          }
          return undefined
        },
        async disconnect() {
          fake.disconnected = true
        },
      }
    }

    async stop() {
      getFakeSdk().stopped = true
      return []
    }
  }

  return {
    ...actual,
    CopilotClient,
  }
})

function setupFakeSdk({
  events = [],
  sendError = null,
  hostSupported = true,
  sandboxDisabled = false,
}: {
  events?: Array<object>
  sendError?: Error | null
  hostSupported?: boolean
  sandboxDisabled?: boolean
}): FakeSdk {
  const fake: FakeSdk = {
    clientOptions: [],
    sessionConfigs: [],
    prompts: [],
    events,
    sendError,
    hostSupported,
    sandboxDisabled,
    disconnected: false,
    stopped: false,
  }
  sdk.current = fake
  return fake
}

test.each([
  {
    name: 'reasoning effort',
    config: {
      model: 'gpt-5.5',
      reasoningEffort: 'high',
    },
    expected: {
      inference: {
        reasoningEffort: 'high',
      },
    },
  },
  {
    name: 'Fusion tier',
    config: {
      model: 'fusion',
      fusionTier: 'max',
    },
    expected: {
      github: {
        capi: {
          fusionTier: 'max',
        },
      },
    },
  },
])('runCopilotSdkSession starts the installed Copilot CLI with $name', async ({config, expected}) => {
  const fake = setupFakeSdk({})

  await runCopilotSdkSession({
    config: parseCopilotSdkRunnerConfig({
      ...config,
      copilotHome: COPILOT_DIR,
      prompt: 'Build a page',
      timeoutMs: 1000,
    }),
    cwd: '/workspace',
    gitHubToken: 'test-token',
    writeLine() {},
  })

  expect(fake.clientOptions).toEqual([
    {
      mode: 'coding-agent',
      runtime: {
        kind: 'spawned-stdio',
        path: '/opt/agent-eval/copilot/bin/copilot',
        workingDirectory: '/workspace',
        baseDirectory: COPILOT_DIR,
      },
      github: {
        token: 'test-token',
        useLoggedInUser: false,
      },
      observability: {
        logLevel: 'none',
      },
    },
  ])
  expect(fake.sessionConfigs).toEqual([
    {
      model: config.model,
      ...expected,
      permissions: {
        onRequest: approveAll,
      },
    },
  ])
  expect(fake.prompts).toEqual([
    {
      options: {
        prompt: 'Build a page',
        agentMode: 'autopilot',
      },
      timeout: 1000,
    },
  ])
  expect(fake.disconnected).toBe(true)
  expect(fake.stopped).toBe(true)
})

test('runCopilotSdkSession writes session events and a result that summarize the session', async () => {
  setupFakeSdk({
    events: [
      {
        type: 'assistant.usage',
        id: 'usage',
        timestamp: '2026-01-01T00:00:00.000Z',
        parentId: null,
        ephemeral: true,
        data: {
          model: 'gpt-5.5',
          duration: 123,
          outputTokens: 42,
        },
      },
      {
        type: 'session.usage_checkpoint',
        id: 'checkpoint',
        timestamp: '2026-01-01T00:00:00.000Z',
        parentId: null,
        data: {
          totalNanoAiu: 2_839_800_000,
        },
      },
      {
        type: 'assistant.message',
        id: 'message',
        timestamp: '2026-01-01T00:00:00.000Z',
        parentId: null,
        data: {
          messageId: 'assistant-message',
          content: 'Done',
        },
      },
    ],
  })
  const lines: Array<string> = []

  await runCopilotSdkSession({
    config: parseCopilotSdkRunnerConfig({
      copilotHome: COPILOT_DIR,
      model: 'gpt-5.5',
      prompt: 'Build a page',
      reasoningEffort: 'high',
      timeoutMs: 1000,
    }),
    cwd: '/workspace',
    gitHubToken: 'test-token',
    writeLine(line) {
      lines.push(line)
    },
  })

  const messages = lines.flatMap(line => {
    return parseMessage(normalizeCopilotMessage(JSON.parse(line)))
  })
  expect(messages.at(-1)).toMatchObject({
    type: 'result',
    sessionId: 'session',
    exitCode: 0,
  })
  expect(getAgentSession(messages)).toMatchObject({
    outputTokens: 42,
    totalApiDurationMs: 123,
    aiCredits: 2.8398,
  })
})

test('runCopilotSdkSession stops the client and writes no result when the session fails', async () => {
  const error = new Error('SDK request failed')
  const fake = setupFakeSdk({
    sendError: error,
  })

  const lines: Array<string> = []

  await expect(
    runCopilotSdkSession({
      config: parseCopilotSdkRunnerConfig({
        copilotHome: COPILOT_DIR,
        model: 'gpt-5.5',
        prompt: 'Build a page',
        reasoningEffort: 'high',
        timeoutMs: 1000,
      }),
      cwd: '/workspace',
      gitHubToken: 'test-token',
      writeLine(line) {
        lines.push(line)
      },
    }),
  ).rejects.toBe(error)

  expect(fake.stopped).toBe(true)
  expect(lines).toEqual([])
})

test('runCopilotSdkSession rejects unsupported hosts before creating a sandboxed session', async () => {
  const fake = setupFakeSdk({hostSupported: false})

  await expect(
    runCopilotSdkSession({
      config: parseCopilotSdkRunnerConfig({
        copilotHome: COPILOT_DIR,
        model: 'gpt-5.5',
        prompt: 'Build a page',
        sandboxed: true,
        timeoutMs: 1000,
      }),
      cwd: '/workspace',
      gitHubToken: 'test-token',
      writeLine() {},
    }),
  ).rejects.toBeInstanceOf(CopilotSandboxPolicyError)

  expect(fake.sessionConfigs).toEqual([])
  expect(fake.stopped).toBe(true)
})

test('runCopilotSdkSession rejects a Copilot policy disabled for the session', async () => {
  const fake = setupFakeSdk({sandboxDisabled: true})

  await expect(
    runCopilotSdkSession({
      config: parseCopilotSdkRunnerConfig({
        copilotHome: COPILOT_DIR,
        model: 'gpt-5.5',
        prompt: 'Build a page',
        sandboxed: true,
        timeoutMs: 1000,
      }),
      cwd: '/workspace',
      gitHubToken: 'test-token',
      writeLine() {},
    }),
  ).rejects.toBeInstanceOf(CopilotSandboxPolicyError)

  expect(fake.stopped).toBe(true)
})

test('runCopilotSdkSession restricts local sessions to the explicit tool allowlist', async () => {
  const fake = setupFakeSdk({})

  await runCopilotSdkSession({
    config: parseCopilotSdkRunnerConfig({
      copilotHome: COPILOT_DIR,
      model: 'gpt-5.5',
      prompt: 'Build a page',
      sandboxed: true,
      timeoutMs: 1000,
    }),
    cwd: '/workspace',
    gitHubToken: 'test-token',
    writeLine() {},
  })

  expect(fake.sessionConfigs[0]?.tools?.availableTools).toEqual([
    'apply_patch',
    'bash',
    'create',
    'edit',
    'glob',
    'grep',
    'view',
  ])
})
