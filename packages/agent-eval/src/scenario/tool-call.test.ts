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

test.each([
  {representation: 'object', args: {skill: 'feedback', args: 'additional fields are allowed'}},
  {representation: 'JSON string', args: '{"skill":"feedback"}'},
])('createToolCallCheck matches $representation arguments independently', async ({args}) => {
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
      messages: [toolCall('skill', args)],
    }),
  ).resolves.toEqual({
    outcomes: [
      {
        type: 'outcome',
        id: 'tool-called',
        status: 'passed',
        annotations: [{message: 'Tool "skill" was requested'}],
      },
    ],
  })
})

test.each([
  {reason: 'wrong tool', toolName: 'bash', args: {skill: 'feedback'}},
  {reason: 'wrong arguments', toolName: 'skill', args: {skill: 'other'}},
  {reason: 'wrong JSON arguments', toolName: 'skill', args: '{"skill":"other"}'},
])('createToolCallCheck rejects $reason independently', async ({toolName, args}) => {
  const check = createToolCallCheck({
    name: 'feedback-skill',
    toolName: 'skill',
    matchArguments: {skill: 'feedback'},
  })
  await using sandbox = await VirtualSandbox.create()

  await expect(check.run({logger, sandbox, messages: [toolCall(toolName, args)]})).resolves.toEqual({
    outcomes: [
      {
        type: 'outcome',
        id: 'tool-called',
        status: 'failed',
        annotations: [{message: 'No call to tool "skill" matched the required arguments'}],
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
        annotations: [{message: 'Tool "bash" was not requested'}],
      },
    ],
  })
})

test('createToolCallCheck rejects missing session messages', async () => {
  const check = createToolCallCheck({name: 'terminal', toolName: 'bash'})
  await using sandbox = await VirtualSandbox.create()

  await expect(check.run({logger, sandbox})).rejects.toThrow('Tool call check requires session messages')
})
