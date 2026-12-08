import {expect, test} from 'vitest'
import type {TranscriptEntry} from './run-details'
import {createRunInsights, formatDuration, getToolType} from './run-insights'

function at(seconds: number): string {
  return new Date(Date.UTC(2026, 8, 15, 0, 0, seconds)).toISOString()
}

function call(
  id: string,
  name: string,
  startSeconds: number | null,
  endSeconds: number | null,
  context?: NonNullable<TranscriptEntry['toolCall']>['context'],
): TranscriptEntry {
  return {
    id,
    label: `Tool call: ${name}`,
    ...(startSeconds === null ? {} : {timestamp: at(startSeconds)}),
    content: '',
    toolCall: {
      name,
      status: endSeconds === null ? 'Started' : 'Completed successfully',
      ...(endSeconds === null ? {} : {completedAt: at(endSeconds)}),
      ...(context ? {context} : {}),
    },
  }
}

test('createRunInsights totals paired calls per tool and counts overlapping tool time once', () => {
  const entries: Array<TranscriptEntry> = [
    {id: 'user', label: 'User', timestamp: at(0), content: 'Fix it'},
    call('a', 'bash', 2, 6),
    call('b', 'view', 4, 5),
    call('c', 'bash', 10, 12),
    {id: 'summary', label: 'Summary', timestamp: at(20), content: 'Done'},
  ]

  const insights = createRunInsights({entries, sessionDurationMs: 0})

  expect(insights.durationMs).toBe(20_000)
  expect(insights.toolCallCount).toBe(3)
  expect(insights.toolTimeMs).toBe(6_000)
  expect(insights.thinkingMs).toBe(14_000)
  expect(insights.tools).toEqual([
    {name: 'bash', toolType: 'Shell', calls: 2, measuredCalls: 2, totalMs: 6_000, averageMs: 3_000},
    {name: 'view', toolType: 'File read', calls: 1, measuredCalls: 1, totalMs: 1_000, averageMs: 1_000},
  ])
  expect(
    insights.toolTypes.map(summary => {
      return [summary.name, summary.totalMs]
    }),
  ).toEqual([
    ['Shell', 6_000],
    ['File read', 1_000],
  ])
  expect(insights.calls[1].span).toEqual({type: 'Measured', startMs: 4_000, endMs: 5_000})
})

test('createRunInsights counts calls without start or completion times but excludes them from durations', () => {
  const entries: Array<TranscriptEntry> = [
    call('started', 'bash', 1, null),
    call('untimed', 'bash', null, null),
    {
      id: 'unmatched',
      label: 'Tool result: Unknown tool',
      timestamp: at(3),
      content: 'Completed successfully',
      toolCall: {name: 'Unknown tool', status: 'Completed successfully', completedAt: at(3)},
    },
  ]

  const insights = createRunInsights({entries, sessionDurationMs: 5_000})

  expect(
    insights.calls.map(insight => {
      return insight.span
    }),
  ).toEqual([{type: 'Started', startMs: 0}, {type: 'Unknown'}, {type: 'Unknown'}])
  expect(insights.toolCallCount).toBe(3)
  expect(insights.tools[0]).toEqual({
    name: 'bash',
    toolType: 'Shell',
    calls: 2,
    measuredCalls: 0,
    totalMs: 0,
    averageMs: null,
  })
  expect(insights.durationMs).toBe(5_000)
  expect(insights.thinkingMs).toBe(5_000)
})

test('createRunInsights reports an untimed span when no timestamps are recorded', () => {
  const insights = createRunInsights({entries: [call('a', 'bash', null, null)], sessionDurationMs: 0})

  expect(insights.span).toEqual({type: 'Untimed'})
  expect(insights.durationMs).toBe(0)
  expect(insights.thinkingMs).toBe(0)
})

test('createRunInsights orders context usage by completion time', () => {
  const entries = [
    call('late', 'view', 5, 6, {currentTokens: 50_000, tokenLimit: 200_000}),
    call('early', 'bash', 0, 2, {currentTokens: 20_000, tokenLimit: 200_000}),
  ]

  const insights = createRunInsights({entries, sessionDurationMs: 0})

  expect(insights.context).toEqual([
    {offsetMs: 2_000, currentTokens: 20_000, tokenLimit: 200_000, ratio: 0.1},
    {offsetMs: 6_000, currentTokens: 50_000, tokenLimit: 200_000, ratio: 0.25},
  ])
})

test.each([
  {name: 'bash', type: 'Shell'},
  {name: 'stop_bash', type: 'Shell'},
  {name: 'view', type: 'File read'},
  {name: 'rg', type: 'Search'},
  {name: 'apply_patch', type: 'Edit'},
  {name: 'primer-get_component', type: 'MCP'},
  {name: 'task_complete', type: 'Other'},
])('getToolType classifies $name as $type', ({name, type}) => {
  expect(getToolType(name)).toBe(type)
})

test.each([
  {name: 'sub-second', ms: 437, text: '437ms'},
  {name: 'seconds', ms: 10_940, text: '10.9s'},
  {name: 'seconds that round up to a minute', ms: 59_970, text: '1m 0s'},
  {name: 'minutes', ms: 294_000, text: '4m 54s'},
  {name: 'hours', ms: 3_780_000, text: '1h 3m'},
])('formatDuration formats $name', ({ms, text}) => {
  expect(formatDuration(ms)).toBe(text)
})
