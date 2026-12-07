'use client'

import {DataTable, Table} from '@primer/react/experimental'
import type {Route} from 'next'
import {useId} from 'react'
import type {BenchmarkPageResults} from '../../../../benchmark-results'
import type {Benchmark} from '../../../../benchmarks'
import {Link} from '../../../../components/Link'

type TableResult = {
  id: string
  name: string
  href?: Route
  reasoningEffort?: string
  comparison: BenchmarkPageResults['comparison']
}

function PerformanceTable({
  title,
  action,
  rowHeading,
  data,
}: {
  title: string
  action?: {
    label: string
    href: Route
  }
  rowHeading: string
  data: Array<TableResult>
}) {
  const headingId = useId()

  return (
    <Table.Container>
      <Table.Title as="h3" id={headingId}>
        {title}
      </Table.Title>
      {action ? (
        <Table.Actions>
          <Link className="text-body-medium" href={action.href} aria-describedby={headingId}>
            {action.label}
          </Link>
        </Table.Actions>
      ) : null}
      <DataTable
        aria-labelledby={headingId}
        columns={[
          {
            id: 'name',
            header: rowHeading,
            field: 'name',
            rowHeader: true,
            minWidth: '24ch',
            maxWidth: '40ch',
            renderCell: row => {
              return (
                <div>
                  {row.href ? <Link href={row.href}>{row.name}</Link> : row.name}
                  {row.reasoningEffort ? (
                    <div className="text-body-small text-muted">{row.reasoningEffort} reasoning</div>
                  ) : null}
                </div>
              )
            },
          },
          {
            id: 'checks',
            header: 'Checks',
            field: 'comparison',
            align: 'end',
            renderCell: row => {
              return row.comparison.checks
            },
          },
          {
            id: 'output-tokens',
            header: 'Output tokens',
            field: 'comparison',
            align: 'end',
            renderCell: row => {
              return row.comparison.outputTokens
            },
          },
          {
            id: 'premium-requests',
            header: 'Premium requests',
            field: 'comparison',
            align: 'end',
            renderCell: row => {
              return row.comparison.premiumRequests
            },
          },
          {
            id: 'ai-credits',
            header: 'AI credits',
            field: 'comparison',
            align: 'end',
            renderCell: row => {
              return row.comparison.aiCredits
            },
          },
          {
            id: 'session-time',
            header: 'Session time',
            field: 'comparison',
            align: 'end',
            renderCell: row => {
              return row.comparison.sessionTime
            },
          },
          {
            id: 'api-time',
            header: 'API time',
            field: 'comparison',
            align: 'end',
            renderCell: row => {
              return row.comparison.apiTime
            },
          },
        ]}
        data={data}
      />
    </Table.Container>
  )
}

export function CapabilityPerformance({
  benchmark,
  results,
  capabilityResults,
  getCapabilityHref,
  getScenarioAction,
}: {
  benchmark: Benchmark
  results: BenchmarkPageResults
  capabilityResults?: BenchmarkPageResults['capabilities'][number]
  getCapabilityHref: (capabilityId: string) => Route
  getScenarioAction: (scenarioId: string) => {
    label: string
    href: Route
  }
}) {
  return (
    <>
      <div className="flex min-w-0 flex-col gap-8">
        <PerformanceTable
          title={capabilityResults ? 'All scenarios' : 'All capabilities'}
          rowHeading="Capability"
          data={
            capabilityResults
              ? [
                  {
                    id: capabilityResults.id,
                    name: capabilityResults.name,
                    comparison: capabilityResults.comparison,
                  },
                ]
              : [
                  {
                    id: 'all',
                    name: 'All capabilities',
                    comparison: results.comparison,
                  },
                  ...results.capabilities.map(item => {
                    return {
                      id: item.id,
                      name: item.name,
                      href: benchmark.capabilities.some(capability => {
                        return capability.id === item.id
                      })
                        ? getCapabilityHref(item.id)
                        : undefined,
                      comparison: item.comparison,
                    }
                  }),
                ]
          }
        />
        {capabilityResults?.scenarios.map(scenario => {
          return (
            <PerformanceTable
              key={scenario.id}
              title={scenario.id}
              action={getScenarioAction(scenario.id)}
              rowHeading="Model"
              data={[
                {
                  id: 'all',
                  name: 'All models',
                  comparison: scenario.comparison,
                },
                ...scenario.models.map(model => {
                  return {
                    id: model.id,
                    name: model.model,
                    reasoningEffort: model.reasoningEffort,
                    comparison: model.comparison,
                  }
                }),
              ]}
            />
          )
        })}
      </div>
      <p className="text-body-small text-muted">
        Capability results aggregate their scenarios and models. Checks average per-check, per-trial pass percentages or
        measurement means, keeping units and directions separate. Skips and errors are excluded from values and shown
        separately.
      </p>
    </>
  )
}
