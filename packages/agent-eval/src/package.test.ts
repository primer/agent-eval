import {expect, expectTypeOf, test} from 'vitest'
import * as agentEval from './'
import * as benchmark from './benchmark'
import {parseMessage, type KnownMessage} from './copilot-cli'
import * as experiment from './experiment'
import {logger} from './logger'
import {VirtualSandbox} from './sandbox'
import * as scenario from './scenario'
import type {CheckConfigRun} from './check'

test('@primer/agent-eval exports', () => {
  expect(Object.keys(agentEval)).toMatchSnapshot()
})

test('@primer/agent-eval/benchmark exports', () => {
  expect(Object.keys(benchmark)).toMatchSnapshot()
})

test('@primer/agent-eval/experiment exports', () => {
  expect(Object.keys(experiment)).toMatchSnapshot()
})

test('@primer/agent-eval/scenario exports', () => {
  expect(Object.keys(scenario)).toMatchSnapshot()
})

test('scenario event guard narrows known messages in custom checks', async () => {
  const event = parseMessage({
    type: 'tool.execution_start',
    id: 'event',
    timestamp: '2026-12-15T00:00:00.000Z',
    parentId: '',
    data: {toolCallId: 'call', toolName: 'bash', arguments: {}, turnId: 'turn', model: 'gpt-5.5'},
  })
  const run: CheckConfigRun = async ({messages}) => {
    const message = messages?.[0]
    if (!message || !scenario.isMessageType(message, 'tool.execution_start')) {
      return {outcomes: []}
    }
    expectTypeOf(message.data.toolName).toEqualTypeOf<string>()
    return {outcomes: [{type: 'outcome', id: message.data.toolName, status: 'passed'}]}
  }
  await using sandbox = await VirtualSandbox.create()

  const result = await run({
    logger,
    sandbox,
    messages: [event],
    getJudgeResult() {
      return undefined
    },
  })

  expect(result).toEqual({
    outcomes: [{type: 'outcome', id: 'bash', status: 'passed'}],
  })
  expect(scenario.isMessageType(event, 'tool.execution_complete')).toBe(false)
})

test('scenario event guard does not narrow messages for union selectors', () => {
  type ToolMessage = Extract<KnownMessage, {type: 'tool.execution_start' | 'tool.execution_complete'}>
  function matchesLiteral(message: ToolMessage) {
    if (scenario.isMessageType(message, 'tool.execution_start')) {
      expectTypeOf(message.type).toEqualTypeOf<'tool.execution_start'>()
    } else {
      expectTypeOf(message.type).toEqualTypeOf<'tool.execution_complete'>()
    }
  }
  function matches(message: ToolMessage, selector: ToolMessage['type']) {
    if (scenario.isMessageType(message, selector)) {
      expectTypeOf(message).toEqualTypeOf<ToolMessage>()
      return true
    }
    expectTypeOf(message).toEqualTypeOf<ToolMessage>()
    return false
  }
  function matchesGeneric<T extends ToolMessage['type']>(message: ToolMessage, selector: T) {
    if (scenario.isMessageType(message, selector)) {
      expectTypeOf(message).toEqualTypeOf<ToolMessage>()
    } else {
      expectTypeOf(message).toEqualTypeOf<ToolMessage>()
    }
  }
  function matchesAnyKnownType(message: ToolMessage, selector: KnownMessage['type']) {
    if (!scenario.isMessageType(message, selector)) {
      expectTypeOf(message).toEqualTypeOf<ToolMessage>()
    }
  }

  const start = parseMessage({
    type: 'tool.execution_start',
    id: 'event',
    timestamp: '2026-12-15T00:00:00.000Z',
    parentId: '',
    data: {toolCallId: 'call', toolName: 'bash', arguments: {}, turnId: 'turn', model: 'gpt-5.5'},
  })
  if (!scenario.isMessageType(start, 'tool.execution_start')) {
    throw new Error('Expected tool start')
  }
  matchesLiteral(start)
  matchesGeneric(start, 'tool.execution_complete')
  matchesAnyKnownType(start, 'tool.execution_complete')
  expect(matches(start, 'tool.execution_start')).toBe(true)
  expect(matches(start, 'tool.execution_complete')).toBe(false)
})
