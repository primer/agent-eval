'use client'

import {Button, SegmentedControl} from '@primer/react'
import {Blankslate} from '@primer/react/experimental'
import {ChevronDownIcon, ToolsIcon} from '@primer/octicons-react'
import {useId, useMemo, useState} from 'react'
import type {TranscriptEntry} from '../../run-details'
import classes from './RunInsights.module.css'
import {
  createRunInsights,
  formatDuration,
  type ContextPoint,
  type RunInsights as RunInsightsData,
  type ToolCallInsight,
  type ToolTimeSummary,
  type ToolType,
} from '../../run-insights'

type RunInsightsProps = {
  entries: ReadonlyArray<TranscriptEntry>
  sessionDurationMs: number
}

type Grouping = 'tool' | 'type'

type Highlight = {
  grouping: Grouping
  name: string
} | null

type HighlightProps = {
  highlight: Highlight
  onHighlight: (highlight: Highlight) => void
}

function matchesHighlight(call: ToolCallInsight, highlight: Highlight): boolean {
  if (highlight === null) {
    return true
  }
  if (highlight.grouping === 'tool') {
    return call.name === highlight.name
  }
  return call.toolType === highlight.name
}

const toolTypeColors: Record<ToolType, string> = {
  Shell: 'var(--data-blue-color-emphasis)',
  'File read': 'var(--data-green-color-emphasis)',
  Search: 'var(--data-orange-color-emphasis)',
  Edit: 'var(--data-purple-color-emphasis)',
  MCP: 'var(--data-pink-color-emphasis)',
  Other: 'var(--data-gray-color-emphasis)',
}

const contextGridlines: ReadonlyArray<number> = [100, 75, 50, 25]

function plural(count: number, singular: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : `${singular}s`}`
}

function formatPercent(ratio: number): string {
  return ratio.toLocaleString('en-US', {
    style: 'percent',
    maximumFractionDigits: 0,
  })
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
}

function toPercent(value: number, total: number): number {
  if (total <= 0) {
    return 0
  }
  return Math.min(100, Math.max(0, (value / total) * 100))
}

function ActivityTimeline({insights, highlight}: {insights: RunInsightsData; highlight: Highlight}) {
  const span = insights.span
  if (span.type === 'Untimed' || span.durationMs <= 0) {
    return null
  }

  const startLabel = formatClock(span.startedAt)
  const endLabel = formatClock(span.endedAt)
  const timedCalls = insights.calls.filter(call => {
    return call.span.type !== 'Unknown'
  })

  return (
    <div className="flex flex-col gap-3 border border-default rounded-md p-4">
      <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3">
        <span className="text-body-small">Main agent</span>
        <div
          aria-label={`Timeline of ${plural(timedCalls.length, 'tool call')} from ${startLabel} to ${endLabel}`}
          className="relative h-4 bg-muted rounded-md overflow-hidden"
          role="img"
        >
          {timedCalls.map(call => {
            if (call.span.type === 'Unknown') {
              return null
            }
            const left = toPercent(call.span.startMs, span.durationMs)
            const width =
              call.span.type === 'Measured' ? toPercent(call.span.endMs - call.span.startMs, span.durationMs) : 0
            return (
              <span
                className={`absolute inset-y-0 ${classes.segment}`}
                data-dimmed={matchesHighlight(call, highlight) ? undefined : ''}
                key={call.id}
                style={{
                  left: `${left}%`,
                  width: `max(2px, ${width}%)`,
                  backgroundColor: toolTypeColors[call.toolType],
                }}
              />
            )
          })}
        </div>
      </div>
      {insights.context.length > 0 ? <ContextUsage points={insights.context} durationMs={span.durationMs} /> : null}
      <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3">
        <span />
        <div className="flex justify-between gap-3 text-caption text-muted tabular-nums">
          <time dateTime={span.startedAt.toISOString()}>{startLabel}</time>
          <time dateTime={span.endedAt.toISOString()}>{endLabel}</time>
        </div>
      </div>
    </div>
  )
}

function ContextUsage({points, durationMs}: {points: ReadonlyArray<ContextPoint>; durationMs: number}) {
  const latest = points[points.length - 1]
  const peak = Math.max(
    ...points.map(point => {
      return point.ratio
    }),
  )
  const coordinates = points.map(point => {
    return {
      x: toPercent(point.offsetMs, durationMs),
      y: 100 - Math.min(100, point.ratio * 100),
    }
  })
  const line = coordinates
    .map(({x, y}, index) => {
      return `${index === 0 ? 'M' : 'L'}${x} ${y}`
    })
    .join(' ')
  const first = coordinates[0]
  const last = coordinates[coordinates.length - 1]
  const area = `${line} L${last.x} 100 L${first.x} 100 Z`
  const description = `Context window usage reached ${formatPercent(latest.ratio)} of ${latest.tokenLimit.toLocaleString('en-US')} tokens, with a peak of ${formatPercent(peak)}`

  return (
    <details className={classes.disclosure} open>
      <summary className={classes.summary}>
        Context · {formatPercent(latest.ratio)}
        <ChevronDownIcon aria-hidden="true" className={classes.chevron} size={12} />
      </summary>
      <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 mt-2">
        <div aria-hidden="true" className="relative h-24 text-caption text-muted tabular-nums">
          {contextGridlines.map(value => {
            return (
              <span
                className="absolute right-0 -translate-y-1/2"
                key={value}
                style={{
                  top: `${100 - value}%`,
                }}
              >
                {value}%
              </span>
            )
          })}
        </div>
        <svg
          aria-label={description}
          className="h-24 w-full overflow-visible"
          preserveAspectRatio="none"
          role="img"
          viewBox="0 0 100 100"
        >
          {contextGridlines.map(value => {
            return (
              <line
                key={value}
                stroke="var(--borderColor-muted)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
                x1={0}
                x2={100}
                y1={100 - value}
                y2={100 - value}
              />
            )
          })}
          <path d={area} fill="var(--data-blue-color-muted)" />
          <path
            d={line}
            fill="none"
            stroke="var(--data-blue-color-emphasis)"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
    </details>
  )
}

function getSummaryDetail(summary: ToolTimeSummary): string {
  const calls = plural(summary.calls, 'call')
  if (summary.averageMs === null) {
    return `${calls} · Duration not recorded`
  }
  return `${formatDuration(summary.totalMs)} · ${calls} · avg ${formatDuration(summary.averageMs)}`
}

function TimeRow({
  summary,
  grouping,
  maxMs,
  onHighlight,
}: {
  summary: ToolTimeSummary
  grouping: Grouping
  maxMs: number
  onHighlight: HighlightProps['onHighlight']
}) {
  return (
    <li>
      <Button
        aria-label={`Highlight ${summary.name} in the activity timeline. ${getSummaryDetail(summary)}.`}
        className={classes.highlightButton}
        onBlur={() => {
          onHighlight(null)
        }}
        onFocus={() => {
          onHighlight({grouping, name: summary.name})
        }}
        onMouseEnter={() => {
          onHighlight({grouping, name: summary.name})
        }}
        onMouseLeave={() => {
          onHighlight(null)
        }}
        size="small"
        variant="invisible"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-body-small">
          {grouping === 'tool' ? <code className="break-all">{summary.name}</code> : <span>{summary.name}</span>}
          <span className="text-muted tabular-nums">{getSummaryDetail(summary)}</span>
        </div>
        <div aria-hidden="true" className="h-1.5 bg-muted rounded-full overflow-hidden">
          <div
            className="h-full rounded-full"
            style={{
              width: `${toPercent(summary.totalMs, maxMs)}%`,
              backgroundColor: toolTypeColors[summary.toolType],
            }}
          />
        </div>
      </Button>
    </li>
  )
}

function ToolTypeLegend({
  summaries,
  onHighlight,
}: {
  summaries: ReadonlyArray<ToolTimeSummary>
  onHighlight: HighlightProps['onHighlight']
}) {
  return (
    <ul aria-label="Tool types" className="list-none m-0 p-0 flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted">
      {summaries.map(summary => {
        return (
          <li key={summary.name}>
            <Button
              aria-label={`Highlight ${summary.name} tools in the activity timeline`}
              className={classes.legendButton}
              onBlur={() => {
                onHighlight(null)
              }}
              onFocus={() => {
                onHighlight({grouping: 'type', name: summary.name})
              }}
              onMouseEnter={() => {
                onHighlight({grouping: 'type', name: summary.name})
              }}
              onMouseLeave={() => {
                onHighlight(null)
              }}
              size="small"
              variant="invisible"
            >
              <span
                aria-hidden="true"
                className="inline-block size-2 rounded-full"
                style={{
                  backgroundColor: toolTypeColors[summary.toolType],
                }}
              />
              {summary.name}
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

function TimeByTool({insights, onHighlight}: {insights: RunInsightsData; onHighlight: HighlightProps['onHighlight']}) {
  const headingId = useId()
  const [grouping, setGrouping] = useState<Grouping>('tool')
  const summaries = grouping === 'tool' ? insights.tools : insights.toolTypes
  const maxMs = Math.max(
    0,
    ...summaries.map(summary => {
      return summary.totalMs
    }),
  )

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-title-small m-0" id={headingId}>
          Time by tool
        </h3>
        {insights.toolCallCount > 0 ? (
          <SegmentedControl
            aria-label="Group time by"
            onChange={index => {
              onHighlight(null)
              setGrouping(index === 0 ? 'tool' : 'type')
            }}
            size="small"
          >
            <SegmentedControl.Button selected={grouping === 'tool'}>All tools</SegmentedControl.Button>
            <SegmentedControl.Button selected={grouping === 'type'}>By type</SegmentedControl.Button>
          </SegmentedControl>
        ) : null}
      </div>
      {insights.toolCallCount === 0 ? (
        <Blankslate border>
          <Blankslate.Visual>
            <ToolsIcon size="medium" />
          </Blankslate.Visual>
          <Blankslate.Heading as="h4">No tool calls</Blankslate.Heading>
          <Blankslate.Description>No tool calls were recorded for this trial.</Blankslate.Description>
        </Blankslate>
      ) : (
        <>
          {grouping === 'tool' ? <ToolTypeLegend onHighlight={onHighlight} summaries={insights.toolTypes} /> : null}
          <ul className="list-none m-0 p-0 flex flex-col gap-3">
            {summaries.map(summary => {
              return (
                <TimeRow
                  grouping={grouping}
                  key={summary.name}
                  maxMs={maxMs}
                  onHighlight={onHighlight}
                  summary={summary}
                />
              )
            })}
          </ul>
        </>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-default pt-3 text-body-small">
        <span>
          Time outside measured tool calls <span className="text-muted">(estimate)</span>
        </span>
        <span className="text-muted tabular-nums">
          {insights.durationMs > 0 ? formatDuration(insights.thinkingMs) : 'Not recorded'}
        </span>
      </div>
    </section>
  )
}

/**
 * Summarizes agent activity for a trial: total time and tool calls, a
 * timeline, context window usage when recorded, and time spent per tool.
 */
export function RunInsights({entries, sessionDurationMs}: RunInsightsProps) {
  const headingId = useId()
  const [highlight, setHighlight] = useState<Highlight>(null)
  const insights = useMemo(() => {
    return createRunInsights({entries, sessionDurationMs})
  }, [entries, sessionDurationMs])
  const summary = [
    ...(insights.durationMs > 0 ? [formatDuration(insights.durationMs)] : []),
    plural(insights.toolCallCount, 'call'),
  ].join(' · ')

  return (
    <div className="flex flex-col gap-8 min-w-0">
      <section aria-labelledby={headingId} className="flex flex-col gap-3 min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="text-title-small m-0" id={headingId}>
            Agent activity
          </h3>
          <p className="text-body-medium text-muted m-0 tabular-nums">{summary}</p>
        </div>
        <ActivityTimeline highlight={highlight} insights={insights} />
      </section>
      <TimeByTool insights={insights} onHighlight={setHighlight} />
    </div>
  )
}

export type {RunInsightsProps}
