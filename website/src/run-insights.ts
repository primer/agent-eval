import type {TranscriptEntry} from './run-details'

type ToolType = 'Shell' | 'File read' | 'Search' | 'Edit' | 'MCP' | 'Other'

type ToolCallSpan =
  | {
      type: 'Measured'
      startMs: number
      endMs: number
    }
  | {
      type: 'Started'
      startMs: number
    }
  | {
      type: 'Unknown'
    }

type ToolCallInsight = {
  id: string
  name: string
  toolType: ToolType
  span: ToolCallSpan
}

type ToolTimeSummary = {
  name: string
  toolType: ToolType
  calls: number
  measuredCalls: number
  totalMs: number
  averageMs: number | null
}

type ContextPoint = {
  offsetMs: number
  currentTokens: number
  tokenLimit: number
  ratio: number
}

type ActivitySpan =
  | {
      type: 'Timed'
      startedAt: Date
      endedAt: Date
      durationMs: number
    }
  | {
      type: 'Untimed'
    }

type RunInsights = {
  span: ActivitySpan
  durationMs: number
  toolCallCount: number
  // Wall-clock time covered by at least one measured tool call; overlapping calls count once.
  toolTimeMs: number
  thinkingMs: number
  calls: Array<ToolCallInsight>
  tools: Array<ToolTimeSummary>
  toolTypes: Array<ToolTimeSummary>
  context: Array<ContextPoint>
}

const TOOL_TYPES: ReadonlyArray<ToolType> = ['Shell', 'File read', 'Search', 'Edit', 'MCP', 'Other']

const toolTypesByName = new Map<string, ToolType>([
  ['bash', 'Shell'],
  ['read_bash', 'Shell'],
  ['write_bash', 'Shell'],
  ['stop_bash', 'Shell'],
  ['list_bash', 'Shell'],
  ['powershell', 'Shell'],
  ['read_powershell', 'Shell'],
  ['write_powershell', 'Shell'],
  ['stop_powershell', 'Shell'],
  ['list_powershell', 'Shell'],
  ['shell', 'Shell'],
  ['view', 'File read'],
  ['read_file', 'File read'],
  ['glob', 'Search'],
  ['grep', 'Search'],
  ['rg', 'Search'],
  ['search', 'Search'],
  ['web_search', 'Search'],
  ['edit', 'Edit'],
  ['create', 'Edit'],
  ['apply_patch', 'Edit'],
  ['str_replace_editor', 'Edit'],
  ['write_file', 'Edit'],
])

function getToolType(name: string): ToolType {
  const type = toolTypesByName.get(name)
  if (type) {
    return type
  }
  // Copilot CLI names MCP tools `<server>-<tool>`; built-in tools use underscores.
  if (name.includes('-')) {
    return 'MCP'
  }
  return 'Other'
}

function parseTime(value: string | undefined): number | null {
  if (value === undefined) {
    return null
  }
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

function getCoveredMs(intervals: ReadonlyArray<{startMs: number; endMs: number}>): number {
  const sorted = intervals.toSorted((first, second) => {
    return first.startMs - second.startMs
  })
  let covered = 0
  let current: {startMs: number; endMs: number} | null = null
  for (const interval of sorted) {
    if (current === null || interval.startMs > current.endMs) {
      if (current !== null) {
        covered += current.endMs - current.startMs
      }
      current = {...interval}
    } else {
      current.endMs = Math.max(current.endMs, interval.endMs)
    }
  }
  if (current !== null) {
    covered += current.endMs - current.startMs
  }
  return covered
}

function summarize(
  calls: ReadonlyArray<ToolCallInsight>,
  getKey: (call: ToolCallInsight) => string,
): Array<ToolTimeSummary> {
  const summaries = new Map<string, ToolTimeSummary>()
  for (const call of calls) {
    const key = getKey(call)
    const summary = summaries.get(key) ?? {
      name: key,
      toolType: call.toolType,
      calls: 0,
      measuredCalls: 0,
      totalMs: 0,
      averageMs: null,
    }
    summary.calls += 1
    if (call.span.type === 'Measured') {
      summary.measuredCalls += 1
      summary.totalMs += call.span.endMs - call.span.startMs
    }
    summaries.set(key, summary)
  }
  return Array.from(summaries.values(), summary => {
    return {
      ...summary,
      averageMs: summary.measuredCalls === 0 ? null : summary.totalMs / summary.measuredCalls,
    }
  }).toSorted((first, second) => {
    return second.totalMs - first.totalMs || second.calls - first.calls || first.name.localeCompare(second.name)
  })
}

/**
 * Derives activity insights from transcript entries. Offsets are relative to
 * the earliest recorded timestamp. `sessionDurationMs` is the duration
 * reported by the runner and is preferred over the transcript's timestamp span.
 */
function createRunInsights({
  entries,
  sessionDurationMs,
}: {
  entries: ReadonlyArray<TranscriptEntry>
  sessionDurationMs: number
}): RunInsights {
  const times = entries.flatMap(entry => {
    return [parseTime(entry.timestamp), parseTime(entry.toolCall?.completedAt)].filter((time): time is number => {
      return time !== null
    })
  })
  const startTime = times.length === 0 ? null : Math.min(...times)
  const endTime = times.length === 0 ? null : Math.max(...times)
  const span: ActivitySpan =
    startTime === null || endTime === null
      ? {type: 'Untimed'}
      : {
          type: 'Timed',
          startedAt: new Date(startTime),
          endedAt: new Date(endTime),
          durationMs: endTime - startTime,
        }

  const calls = entries.flatMap((entry): Array<ToolCallInsight> => {
    const toolCall = entry.toolCall
    if (!toolCall) {
      return []
    }
    const completedAt = parseTime(toolCall.completedAt)
    // Results without a matching start are recorded on the result entry, so the start time is unknown.
    const startedAt = entry.label.startsWith('Tool result:') ? null : parseTime(entry.timestamp)
    let callSpan: ToolCallSpan = {type: 'Unknown'}
    if (startTime !== null && startedAt !== null) {
      callSpan =
        completedAt !== null && completedAt >= startedAt
          ? {type: 'Measured', startMs: startedAt - startTime, endMs: completedAt - startTime}
          : {type: 'Started', startMs: startedAt - startTime}
    }
    return [
      {
        id: entry.id,
        name: toolCall.name,
        toolType: getToolType(toolCall.name),
        span: callSpan,
      },
    ]
  })

  const toolTimeMs = getCoveredMs(
    calls.flatMap(call => {
      return call.span.type === 'Measured' ? [call.span] : []
    }),
  )
  const durationMs = sessionDurationMs > 0 ? sessionDurationMs : span.type === 'Timed' ? span.durationMs : 0

  const context = entries
    .flatMap((entry): Array<ContextPoint> => {
      const usage = entry.toolCall?.context
      const completedAt = parseTime(entry.toolCall?.completedAt)
      if (!usage || completedAt === null || startTime === null) {
        return []
      }
      return [
        {
          offsetMs: completedAt - startTime,
          currentTokens: usage.currentTokens,
          tokenLimit: usage.tokenLimit,
          ratio: usage.currentTokens / usage.tokenLimit,
        },
      ]
    })
    .toSorted((first, second) => {
      return first.offsetMs - second.offsetMs
    })

  const toolTypes = summarize(calls, call => {
    return call.toolType
  }).toSorted((first, second) => {
    return (
      second.totalMs - first.totalMs ||
      second.calls - first.calls ||
      TOOL_TYPES.indexOf(first.toolType) - TOOL_TYPES.indexOf(second.toolType)
    )
  })

  return {
    span,
    durationMs,
    toolCallCount: calls.length,
    toolTimeMs,
    thinkingMs: Math.max(0, durationMs - toolTimeMs),
    calls,
    tools: summarize(calls, call => {
      return call.name
    }),
    toolTypes,
    context,
  }
}

function formatDuration(milliseconds: number): string {
  const ms = Math.max(0, milliseconds)
  if (ms < 1000) {
    return `${Math.round(ms)}ms`
  }
  if (ms < 60_000) {
    const seconds = Math.round(ms / 100) / 10
    return seconds >= 60 ? '1m 0s' : `${seconds.toFixed(1)}s`
  }
  const totalSeconds = Math.round(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  return `${minutes}m ${seconds}s`
}

export {createRunInsights, formatDuration, getToolType, TOOL_TYPES}
export type {ActivitySpan, ContextPoint, RunInsights, ToolCallInsight, ToolCallSpan, ToolTimeSummary, ToolType}
