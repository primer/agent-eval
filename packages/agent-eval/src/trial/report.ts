import type {RunTrialResult} from './run'
import type {Trial} from './trial'
import {formatCredits, formatDuration, formatNumber, type TableRow} from '../report/format'
import {
  addCheckValues,
  formatCheckSummaries,
  getCheckDimensions,
  getCheckValue,
  getMedianCheckValues,
  getTrialCheckValues,
  median,
  type CheckDimension,
  type CheckSummary,
  type TrialCheckValue,
} from '../report/checks'

type TrialSummary = {
  runs: number
  checks: Map<string, CheckSummary>
  scenarioRuns: Map<string, number>
  outputTokens: number
  premiumRequests: number
  aiCredits: number | null
  sessionDurationMs: number
  totalApiDurationMs: number
}

const TRIAL_SUMMARY_COLUMNS = ['Runs', 'Output Tokens', 'Premium Requests', 'AI Credits', 'Session Time', 'API Time']

const REPORT_USAGE_NOTE = 'Usage totals include implementation-agent sessions only (judge sessions excluded).'

const REPORT_RETRIES_NOTE =
  'Trial combinations with retries use the median of their runs for each check and usage value; rollups combine those medians.'

const REPORT_CHECKS_NOTE =
  'Checks average per-check, per-trial pass percentages or measurement means, keeping different units and directions separate. ' +
  'Skipped outcomes and errors are excluded from values and shown separately. ' +
  'Ordering uses equal-weight ranks across shared checks with values for every run and no errors; measurements without a direction are not ranked. Usage breaks ties.'

function createTrialSummary(): TrialSummary {
  return {
    runs: 0,
    checks: new Map(),
    scenarioRuns: new Map(),
    outputTokens: 0,
    premiumRequests: 0,
    aiCredits: null,
    sessionDurationMs: 0,
    totalApiDurationMs: 0,
  }
}

type TrialUsage = Pick<
  TrialSummary,
  'outputTokens' | 'premiumRequests' | 'aiCredits' | 'sessionDurationMs' | 'totalApiDurationMs'
>

/**
 * The results of every run of a trial combination, using the median of runs
 * for each value
 */
type TrialRuns = TrialUsage & {
  runs: number
  scenarioId: string
  checks: Array<TrialCheckValue>
}

function getTrialUsage(result: RunTrialResult): TrialUsage {
  const usage: TrialUsage = {
    outputTokens: 0,
    premiumRequests: 0,
    aiCredits: null,
    sessionDurationMs: 0,
    totalApiDurationMs: 0,
  }
  for (const session of result.agent.sessions) {
    usage.outputTokens += session.outputTokens
    usage.premiumRequests += session.premiumRequests
    if (session.aiCredits !== undefined) {
      usage.aiCredits = (usage.aiCredits ?? 0) + session.aiCredits
    }
    usage.sessionDurationMs += session.sessionDurationMs
    usage.totalApiDurationMs += session.totalApiDurationMs
  }
  return usage
}

type ReportTrial = Trial & {
  capability?: {id: string}
}

function getTrialCombinationKey(trial: ReportTrial): string {
  return JSON.stringify([
    trial.treatment.id,
    trial.runner,
    trial.capability?.id ?? null,
    trial.scenario.id,
    trial.model.name,
    trial.model.reasoningEffort,
  ])
}

/**
 * Groups results by trial combination (treatment, runner, capability, scenario,
 * and model) so that retries of a combination report the median of their runs.
 */
function summarizeTrialRuns<T extends ReportTrial>(
  results: Array<{trial: T; result: RunTrialResult}>,
): Array<{trial: T; runs: TrialRuns}> {
  const groups = new Map<string, Array<{trial: T; result: RunTrialResult}>>()
  for (const entry of results) {
    const key = getTrialCombinationKey(entry.trial)
    const group = groups.get(key) ?? []
    group.push(entry)
    groups.set(key, group)
  }

  return [...groups.values()].map(group => {
    const [{trial, result}] = group
    const usage = group.map(entry => getTrialUsage(entry.result))
    const aiCredits = usage.flatMap(value => (value.aiCredits === null ? [] : [value.aiCredits]))
    return {
      trial,
      runs: {
        runs: group.length,
        scenarioId: result.trial.scenario.id,
        checks: getMedianCheckValues(
          group.map(entry => getTrialCheckValues(entry.result.trial.scenario.id, entry.result.checks)),
        ),
        outputTokens: median(usage.map(value => value.outputTokens)),
        premiumRequests: median(usage.map(value => value.premiumRequests)),
        aiCredits: aiCredits.length > 0 ? median(aiCredits) : null,
        sessionDurationMs: median(usage.map(value => value.sessionDurationMs)),
        totalApiDurationMs: median(usage.map(value => value.totalApiDurationMs)),
      },
    }
  })
}

function hasRetries(entries: Array<{runs: TrialRuns}>): boolean {
  return entries.some(({runs}) => runs.runs > 1)
}

function addTrialRunsToSummary(summary: TrialSummary, runs: TrialRuns): void {
  summary.runs += runs.runs
  summary.scenarioRuns.set(runs.scenarioId, (summary.scenarioRuns.get(runs.scenarioId) ?? 0) + 1)
  addCheckValues(summary.checks, runs.checks)

  summary.outputTokens += runs.outputTokens
  summary.premiumRequests += runs.premiumRequests
  if (runs.aiCredits !== null) {
    summary.aiCredits = (summary.aiCredits ?? 0) + runs.aiCredits
  }
  summary.sessionDurationMs += runs.sessionDurationMs
  summary.totalApiDurationMs += runs.totalApiDurationMs
}

function compareTrialSummaries(a: TrialSummary, b: TrialSummary): number {
  return (
    Number(a.runs === 0) - Number(b.runs === 0) ||
    a.outputTokens - b.outputTokens ||
    a.sessionDurationMs - b.sessionDurationMs ||
    a.premiumRequests - b.premiumRequests ||
    a.totalApiDurationMs - b.totalApiDurationMs
  )
}

function createTrialSummaryComparator(summaries: Array<TrialSummary>): (a: TrialSummary, b: TrialSummary) => number {
  const ranks = new Map<TrialSummary, number>()

  for (const {key} of getCheckDimensions(summaries)) {
    const values = summaries.flatMap(summary => {
      const check = summary.checks.get(key)
      const value = getCheckValue(check)
      if (
        !check ||
        value === null ||
        !check.direction ||
        check.errors > 0 ||
        check.count !== summary.scenarioRuns.get(check.scenarioId)
      ) {
        return []
      }
      return [{summary, value: check.direction === 'lower-is-better' ? value : -value}]
    })
    if (values.length !== summaries.length) {
      continue
    }

    const ordered = values.toSorted((a, b) => {
      return a.value - b.value
    })
    for (let start = 0; start < ordered.length;) {
      let end = start + 1
      while (end < ordered.length && ordered[end].value === ordered[start].value) {
        end += 1
      }
      const rank = (start + end - 1) / 2
      for (let index = start; index < end; index += 1) {
        const {summary} = ordered[index]
        ranks.set(summary, (ranks.get(summary) ?? 0) + rank)
      }
      start = end
    }
  }

  return (a, b) => {
    return (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0) || compareTrialSummaries(a, b)
  }
}

function formatTrialSummary(summary: TrialSummary, dimensions: Array<CheckDimension> = []): TableRow {
  return {
    Runs: summary.runs,
    ...formatCheckSummaries(summary, dimensions),
    'Output Tokens': formatNumber(summary.outputTokens),
    'Premium Requests': formatNumber(summary.premiumRequests),
    'AI Credits': summary.aiCredits === null ? 'N/A' : formatCredits(summary.aiCredits),
    'Session Time': formatDuration(summary.sessionDurationMs),
    'API Time': formatDuration(summary.totalApiDurationMs),
  }
}

export {
  REPORT_CHECKS_NOTE,
  REPORT_RETRIES_NOTE,
  REPORT_USAGE_NOTE,
  TRIAL_SUMMARY_COLUMNS,
  addTrialRunsToSummary,
  compareTrialSummaries,
  createTrialSummaryComparator,
  createTrialSummary,
  formatTrialSummary,
  hasRetries,
  summarizeTrialRuns,
}
export type {TrialRuns, TrialSummary}
