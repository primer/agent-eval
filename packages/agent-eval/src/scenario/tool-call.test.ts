import {expect, test} from 'vitest'
import {parseMessage} from '../copilot-cli'
import {logger} from '../logger'
import {VirtualSandbox} from '../sandbox'
import {createToolCallCheck} from './tool-call'

function toolCall(toolName: string, args: string | Record<string, unknown>) {
  return parseMessage({
    type: 'tool.execution_start',
    id: 'event',
    timestamp: '2026-12-15T00:00:00.000Z',
    parentId: '',
    data: {
      toolCallId: 'call',
      toolName,
      arguments: args,
      turnId: 'turn',
      model: 'gpt-5.5',
    },
  })
}

test('createToolCallCheck matches a specific skill invocation and ignores other calls', async () => {
  const check = createToolCallCheck({
    name: 'feedback-skill',
    toolName: 'skill',
    matchArguments: {skill: 'feedback'},
  })
  await using sandbox = await VirtualSandbox.create()

  await expect(
    check.run({
      logger,
      sandbox,
      messages: [
        toolCall('bash', 'echo feedback'),
        toolCall('skill', {skill: 'other'}),
        toolCall('skill', {skill: 'feedback', args: 'additional fields are allowed'}),
        toolCall('skill', '{"skill":"feedback"}'),
      ],
    }),
  ).resolves.toEqual({
    outcomes: [
      {
        type: 'outcome',
        id: 'tool-called',
        status: 'passed',
        annotations: [{message: 'Tool "skill" was called'}],
      },
    ],
  })
})

test('createToolCallCheck reports a missing matching tool call as a failed outcome', async () => {
  const check = createToolCallCheck({name: 'terminal', toolName: 'bash'})
  await using sandbox = await VirtualSandbox.create()

  await expect(check.run({logger, sandbox, messages: [toolCall('edit', 'file.ts')]})).resolves.toEqual({
    outcomes: [
      {
        type: 'outcome',
        id: 'tool-called',
        status: 'failed',
        annotations: [{message: 'Tool "bash" was not called'}],
      },
    ],
  })
})

test('createToolCallCheck rejects missing session messages', async () => {
  const check = createToolCallCheck({name: 'terminal', toolName: 'bash'})
  await using sandbox = await VirtualSandbox.create()

  await expect(check.run({logger, sandbox})).rejects.toThrow('Tool call check requires session messages')
})
