import type {CheckOutput} from '@primer/agent-eval'
import {
  ChecklistIcon,
  CheckIcon,
  ChevronDownIcon,
  GraphIcon,
  SkipIcon,
  StopIcon,
  XIcon,
  type Icon as OcticonIcon,
} from '@primer/octicons-react'
import {Blankslate} from '@primer/react/experimental'
import {DonutChart} from './DonutChart'
import classes from './CheckResults.module.css'

type CheckValue = CheckOutput['result'] extends infer Result
  ? Result extends {type: 'outcomes'; outcomes: Array<infer Value>}
    ? Value
    : Result extends {type: 'measurements'; measurements: Array<infer Value>}
      ? Value
      : never
  : never

type RowStatus = 'error' | 'failed' | 'skipped' | 'passed' | 'measurement'

type Row = {
  key: number
  status: RowStatus
  label: string
  detail: string
}

const rowOrder: Record<RowStatus, number> = {
  error: 0,
  failed: 1,
  skipped: 2,
  measurement: 3,
  passed: 4,
}

const rowStyles: Record<RowStatus, {icon: OcticonIcon; color: string; text: string}> = {
  error: {icon: StopIcon, color: 'text-danger', text: 'Errored'},
  failed: {icon: XIcon, color: 'text-danger', text: 'Failed'},
  skipped: {icon: SkipIcon, color: 'text-muted', text: 'Skipped'},
  measurement: {icon: GraphIcon, color: 'text-muted', text: 'Measured'},
  passed: {icon: CheckIcon, color: 'text-success', text: 'Successful'},
}

function toRow(result: CheckOutput['result'], value: CheckValue, index: number): Row {
  if (value.type === 'error') {
    return {key: index, status: 'error', label: 'Check error', detail: value.message}
  }
  if (value.type === 'measurement') {
    const unit = result.type === 'measurements' && result.unit ? ` ${result.unit}` : ''
    return {key: index, status: 'measurement', label: `Measurement ${index + 1}`, detail: `${value.value}${unit}`}
  }
  return {
    key: index,
    status: value.status,
    label: value.id ?? `Outcome ${index + 1}`,
    detail: rowStyles[value.status].text,
  }
}

function plural(count: number, singular: string, pluralForm = `${singular}s`) {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : pluralForm}`
}

function summarize(rows: ReadonlyArray<Row>) {
  const counts = {error: 0, failed: 0, skipped: 0, passed: 0, measurement: 0}
  for (const row of rows) {
    counts[row.status] += 1
  }
  const parts = [
    counts.error > 0 ? `${counts.error} errored` : null,
    counts.failed > 0 ? `${counts.failed} failing` : null,
    counts.skipped > 0 ? `${counts.skipped} skipped` : null,
    counts.passed > 0 ? `${counts.passed} successful` : null,
  ].filter(part => {
    return part !== null
  })
  const outcomes = counts.error + counts.failed + counts.skipped + counts.passed
  const description = [
    parts.length > 0 ? `${parts.join(', ')} ${outcomes === 1 ? 'check' : 'checks'}` : null,
    counts.measurement > 0 ? plural(counts.measurement, 'measurement') : null,
  ]
    .filter(part => {
      return part !== null
    })
    .join(', ')
  const title =
    counts.error + counts.failed > 0
      ? 'Some checks were not successful'
      : counts.skipped > 0
        ? 'Some checks were skipped'
        : counts.passed > 0
          ? 'All checks have passed'
          : counts.measurement > 0
            ? 'Measurements recorded'
            : 'No values recorded'
  return {counts, title, description: description || 'No values were recorded'}
}

function CheckRow({row}: {row: Row}) {
  const {icon: Icon, color} = rowStyles[row.status]
  return (
    <li className="flex items-start gap-2 px-4 py-2 border-t border-default first:border-t-0 min-w-0 text-body-medium">
      <span className={`${color} shrink-0 h-[1lh] flex items-center`}>
        <Icon aria-hidden="true" />
      </span>
      <span className="flex flex-wrap items-baseline gap-x-1 min-w-0 break-words">
        <span>{row.label}</span>
        <span className="text-body-small text-muted whitespace-pre-wrap">{row.detail}</span>
      </span>
    </li>
  )
}

export function CheckResults({checks}: {checks: Array<CheckOutput>}) {
  if (checks.length === 0) {
    return (
      <Blankslate border>
        <Blankslate.Visual>
          <ChecklistIcon size="medium" />
        </Blankslate.Visual>
        <Blankslate.Heading as="h3">No checks</Blankslate.Heading>
        <Blankslate.Description>No check results were recorded for this trial.</Blankslate.Description>
      </Blankslate>
    )
  }

  const groups = checks.map(({check, result}) => {
    const values: Array<CheckValue> = result.type === 'outcomes' ? result.outcomes : result.measurements
    const rows = values
      .map((value, index) => {
        return toRow(result, value, index)
      })
      .sort((a, b) => {
        return rowOrder[a.status] - rowOrder[b.status]
      })
    return {check, result, rows}
  })
  const summary = summarize(
    groups.flatMap(group => {
      return group.rows
    }),
  )

  return (
    <section className="border-thin border-default rounded-md overflow-hidden">
      <header className="flex items-center gap-3 p-4">
        <DonutChart
          segments={[
            {id: 'error', value: summary.counts.error + summary.counts.failed, color: 'var(--fgColor-danger)'},
            {id: 'skipped', value: summary.counts.skipped, color: 'var(--fgColor-muted)'},
            {id: 'measurement', value: summary.counts.measurement, color: 'var(--fgColor-accent)'},
            {id: 'passed', value: summary.counts.passed, color: 'var(--fgColor-success)'},
          ]}
          size={32}
          thickness={4}
        />
        <div className="min-w-0">
          <h3 className="text-body-large font-semibold m-0">{summary.title}</h3>
          <p className="text-body-small text-muted m-0">{summary.description}</p>
        </div>
      </header>
      <div className="border-t border-default bg-default p-4 flex flex-col gap-4">
        {groups.map(({check, result, rows}, index) => {
          const passed = rows.filter(row => {
            return row.status === 'passed'
          })
          const other = rows.filter(row => {
            return row.status !== 'passed'
          })
          return (
            <section key={index} className="min-w-0">
              <h4 className="text-body-medium font-semibold m-0">
                {check.name}
                {result.id !== undefined ? ` / ${result.id}` : ''}
              </h4>
              {check.description ? <p className="text-body-small text-muted mt-1 mb-0">{check.description}</p> : null}
              {result.type === 'measurements' ? (
                <p className="text-body-small text-muted mt-1 mb-0">
                  Unit: {result.unit ?? 'not specified'}. Direction: {result.direction ?? 'not specified'}.
                </p>
              ) : null}
              {rows.length === 0 ? (
                <p className="text-body-small text-muted mt-2 mb-0">No values were recorded for this check.</p>
              ) : (
                <div className="mt-2 bg-muted border-thin border-default rounded-md overflow-hidden">
                  {other.length > 0 ? (
                    <ul className="list-none p-0 m-0">
                      {other.map(row => {
                        return <CheckRow key={row.key} row={row} />
                      })}
                    </ul>
                  ) : null}
                  {passed.length > 0 ? (
                    <details
                      className={`${classes.disclosure}${other.length > 0 ? ' border-t border-default' : ''}`}
                      open
                    >
                      <summary className={classes.summary}>
                        {plural(passed.length, 'successful check')}
                        <ChevronDownIcon aria-hidden="true" className={classes.chevron} size={12} />
                      </summary>
                      <ul className="list-none p-0 m-0 -mx-2 -mb-1 mt-1">
                        {passed.map(row => {
                          return <CheckRow key={row.key} row={row} />
                        })}
                      </ul>
                    </details>
                  ) : null}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </section>
  )
}
