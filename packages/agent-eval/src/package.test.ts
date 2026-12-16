import {expect, expectTypeOf, test} from 'vitest'
import * as agentEval from './'
import * as benchmark from './benchmark'
import {parseMessage} from './copilot-cli'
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

  await expect(run({logger, sandbox, messages: [event]})).resolves.toEqual({
    outcomes: [{type: 'outcome', id: 'bash', status: 'passed'}],
  })
  expect(scenario.isMessageType(event, 'tool.execution_complete')).toBe(false)
})
