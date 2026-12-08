import {expect, test, vi} from 'vitest'
import {parseMessage} from './copilot-cli'
import {normalizeCopilotMessage, runCopilotSdk} from './copilot-sdk'
import {COPILOT_DIR, NODE_USER, VirtualSandbox} from './sandbox'

test('normalizes SDK messages for existing session parsing', () => {
  const message = parseMessage(
    normalizeCopilotMessage({
      type: 'assistant.message',
      id: 'message',
      timestamp: '2026-01-01T00:00:00.000Z',
      parentId: null,
      data: {messageId: 'assistant-message', content: 'Done', outputTokens: 42},
    }),
  )
  expect(message).toMatchObject({
    parentId: '',
    data: {
      content: 'Done',
      outputTokens: 42,
      toolRequests: [],
      interactionId: '',
      turnId: '',
      requestId: '',
    },
  })
})

test.each([true, false])('normalizes partial SDK tool results (success: %s)', success => {
  const message = parseMessage(
    normalizeCopilotMessage({
      type: 'tool.execution_complete',
      id: 'message',
      timestamp: '2026-01-01T00:00:00.000Z',
      parentId: null,
      data: {toolCallId: 'tool', success, ...(success ? {result: {content: 'Done'}} : {error: {message: 'Failed'}})},
    }),
  )
  expect(message).toMatchObject({
    data: success ? {result: {content: 'Done', detailedContent: ''}} : {error: {message: 'Failed', code: ''}},
  })
})

test.each([
  {
    name: 'reasoning effort',
    model: {name: 'gpt-5.5', reasoningEffort: 'high'},
    options: {reasoningEffort: 'high'},
  },
  {
    name: 'Fusion tier',
    model: {name: 'fusion', reasoningEffort: 'max'},
    options: {fusionTier: 'max'},
  },
] as const)('uses the bundled SDK runner with $name without writing the token to disk', async ({model, options}) => {
  await using sandbox = await VirtualSandbox.create()
  const runCommand = vi.spyOn(sandbox, 'runCommand').mockResolvedValue({
    stdout: `\n${JSON.stringify({
      type: 'assistant.message',
      id: 'message',
      timestamp: '2026-01-01T00:00:00.000Z',
      parentId: null,
      data: {messageId: 'assistant-message', content: 'Done', outputTokens: 42},
    })}\n\n`,
    stderr: '',
    exitCode: 0,
  })
  const writeFile = vi.spyOn(sandbox, 'writeFile')
  const messages = await runCopilotSdk({
    sandbox,
    copilotToken: 'test-token',
    prompt: 'Build a page',
    model,
  })
  expect(runCommand).toHaveBeenCalledExactlyOnceWith(
    'node',
    ['/opt/agent-eval/sdk-runner/run.cjs', '/opt/agent-eval/sdk-runner/config.json'],
    {
      user: NODE_USER,
      env: {
        COPILOT_GITHUB_TOKEN: 'test-token',
        COPILOT_OTEL_ENABLED: 'true',
        COPILOT_OTEL_EXPORTER_TYPE: 'file',
        COPILOT_OTEL_FILE_EXPORTER_PATH: expect.stringMatching(new RegExp(`^${COPILOT_DIR}/otel-.*\\.jsonl$`)),
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: 'false',
      },
    },
  )
  expect(writeFile).toHaveBeenCalledExactlyOnceWith(
    '/opt/agent-eval/sdk-runner/config.json',
    JSON.stringify({
      copilotHome: COPILOT_DIR,
      model: model.name,
      prompt: 'Build a page',
      ...options,
      timeoutMs: 60 * 60 * 1000,
    }),
  )
  for (const [, contents] of writeFile.mock.calls) {
    expect(contents).not.toContain('test-token')
  }
  expect(messages).toEqual([
    parseMessage(
      normalizeCopilotMessage({
        type: 'assistant.message',
        id: 'message',
        timestamp: '2026-01-01T00:00:00.000Z',
        parentId: null,
        data: {messageId: 'assistant-message', content: 'Done', outputTokens: 42},
      }),
    ),
  ])
})

test('writes the sandboxed SDK runner configuration under the writable temporary directory', async () => {
  await using sandbox = await VirtualSandbox.create()
  const runCommand = vi.spyOn(sandbox, 'runCommand').mockResolvedValue({
    stdout: '',
    stderr: '',
    exitCode: 0,
  })
  const writeFile = vi.spyOn(sandbox, 'writeFile')

  await runCopilotSdk({
    sandbox,
    sandboxed: true,
    copilotToken: 'test-token',
    prompt: 'Build a page',
    model: {name: 'gpt-5.5', reasoningEffort: 'high'},
  })

  expect(writeFile).toHaveBeenCalledExactlyOnceWith(
    '/tmp/agent-eval-sdk-runner-config.json',
    JSON.stringify({
      copilotHome: COPILOT_DIR,
      model: 'gpt-5.5',
      prompt: 'Build a page',
      sandboxed: true,
      reasoningEffort: 'high',
      timeoutMs: 60 * 60 * 1000,
    }),
  )
  expect(runCommand).toHaveBeenCalledExactlyOnceWith(
    'node',
    ['/opt/agent-eval/sdk-runner/run.cjs', '/tmp/agent-eval-sdk-runner-config.json'],
    expect.objectContaining({user: NODE_USER}),
  )
})

test('propagates bundled runner failures', async () => {
  await using sandbox = await VirtualSandbox.create()
  const error = new Error('SDK runner failed')
  vi.spyOn(sandbox, 'runCommand').mockRejectedValue(error)
  await expect(
    runCopilotSdk({
      sandbox,
      copilotToken: 'test-token',
      prompt: 'Build a page',
      model: {name: 'gpt-5.5', reasoningEffort: 'high'},
    }),
  ).rejects.toBe(error)
})
