import {renderToStaticMarkup} from 'react-dom/server'
import {expect, test} from 'vitest'
import type {TranscriptEntry} from '../../run-details'
import {RunInsights} from './RunInsights'

const entries: Array<TranscriptEntry> = [
  {id: 'user', label: 'User', timestamp: '2026-09-15T00:00:00.000Z', content: 'Fix it'},
  {
    id: 'bash',
    label: 'Tool call: bash',
    timestamp: '2026-09-15T00:00:01.000Z',
    content: 'pwd',
    toolCall: {
      name: 'bash',
      status: 'Completed successfully',
      completedAt: '2026-09-15T00:00:01.437Z',
      context: {currentTokens: 76_000, tokenLimit: 200_000},
    },
  },
  {id: 'summary', label: 'Summary', timestamp: '2026-09-15T00:00:10.000Z', content: 'Done'},
]

test('renders activity totals, a described timeline, context usage, tool time, and thinking time', () => {
  const html = renderToStaticMarkup(<RunInsights entries={entries} sessionDurationMs={294_000} />)

  expect(html).toContain('4m 54s · 1 call')
  expect(html).toContain('Timeline of 1 tool call from')
  expect(html).toContain('Context · 38%')
  expect(html).toContain('Context window usage reached 38% of 200,000 tokens')
  expect(html).toContain('437ms · 1 call · avg 437ms')
  expect(html).toContain('All tools')
  expect(html).toContain('By type')
  expect(html).toMatch(/Time outside measured tool calls.*4m 54s/)
})

test('omits the timeline and context usage when no timestamps are recorded', () => {
  const html = renderToStaticMarkup(
    <RunInsights
      entries={[{id: 'view', label: 'Tool call: view', content: '', toolCall: {name: 'view', status: 'Started'}}]}
      sessionDurationMs={0}
    />,
  )

  expect(html).not.toContain('Main agent')
  expect(html).not.toContain('Context ·')
  expect(html).toContain('1 call · Duration not recorded')
  expect(html).toMatch(/Time outside measured tool calls.*Not recorded/)
})

test('shows an empty state when no tool calls are recorded', () => {
  const html = renderToStaticMarkup(<RunInsights entries={[]} sessionDurationMs={1_000} />)

  expect(html).toContain('No tool calls were recorded for this trial.')
  expect(html).not.toContain('All tools')
})

test('makes tool summaries and type legend keyboard focusable', () => {
  const html = renderToStaticMarkup(<RunInsights entries={entries} sessionDurationMs={294_000} />)

  expect(html).toContain('aria-label="Highlight bash in the activity timeline. 437ms · 1 call · avg 437ms."')
  expect(html).toContain('aria-label="Highlight Shell tools in the activity timeline"')
})

test('labels time outside incomplete tool calls as an estimate', () => {
  const html = renderToStaticMarkup(
    <RunInsights
      entries={[
        {
          id: 'started',
          label: 'Tool call: bash',
          timestamp: '2026-09-15T00:00:01.000Z',
          content: '',
          toolCall: {name: 'bash', status: 'Started'},
        },
      ]}
      sessionDurationMs={5_000}
    />,
  )

  expect(html).toContain('Time outside measured tool calls')
  expect(html).toContain('(estimate)')
  expect(html).toContain('5.0s')
})
