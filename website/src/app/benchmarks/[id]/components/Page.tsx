'use client'

import {Blankslate, DataTable, Table} from '@primer/react/experimental'
import type {Route} from 'next'
import type {BenchmarkPageResults} from '../../../../benchmark-results'
import type {Benchmark} from '../../../../benchmarks'
import {Link} from '../../../../components/Link'
import {getBenchmarkRunHref} from '../../../../run-routes'
import {HistoryIcon, ListUnorderedIcon} from '@primer/octicons-react'
import {BenchmarkLayout} from './BenchmarkLayout'
import {CapabilityPerformance} from './CapabilityPerformance'

type BenchmarkRun = {
  id: string
  name: string
  resultCount: number
  checks: string
}

export function Page({
  benchmark,
  results,
  runs,
  capabilityId,
  tab = 'overview',
}: {
  benchmark: Benchmark
  results: BenchmarkPageResults | null
  runs: Array<BenchmarkRun>
  capabilityId?: string
  tab?: 'overview' | 'runs'
}) {
  const capability = benchmark.capabilities.find(item => {
    return item.id === capabilityId
  })
  const capabilityResults = results?.capabilities.find(item => {
    return item.id === capabilityId
  })
  const scenarios = new Set(
    (capability ? [capability] : benchmark.capabilities).flatMap(item => {
      return item.scenarios.map(scenario => {
        return scenario.id
      })
    }),
  )
  const overviewHref = `/benchmarks/${benchmark.id}` as Route

  return (
    <BenchmarkLayout
      benchmark={benchmark}
      capability={capability}
      navigation={{
        allHref: overviewHref,
        allCurrent: !capability && tab === 'overview',
        getCapabilityHref: id => {
          return `/benchmarks/${benchmark.id}/capabilities/${id}` as Route
        },
      }}
      tabs={[
        {
          id: 'overview',
          label: 'Overview',
          href: capability ? (`/benchmarks/${benchmark.id}/capabilities/${capability.id}` as Route) : overviewHref,
          icon: ListUnorderedIcon,
        },
        {
          id: 'runs',
          label: 'Runs',
          href: `/benchmarks/${benchmark.id}/runs` as Route,
          icon: HistoryIcon,
          counter: runs.length,
        },
      ]}
      tabsLabel="Benchmark views"
      currentTab={tab}
      breadcrumbs={[
        {
          label: 'Benchmarks',
          href: '/benchmarks',
        },
        ...(capability
          ? [
              {
                label: benchmark.name,
                href: overviewHref,
              },
            ]
          : []),
      ]}
      title={capability?.name ?? benchmark.name}
      description={capability ? `Capability results for ${benchmark.name}.` : benchmark.description}
    >
      {tab === 'runs' ? (
        <section aria-labelledby="runs-heading">
          <h2 id="runs-heading" className="text-title-small mb-4">
            Benchmark runs
          </h2>
          {runs.length > 0 ? (
            <Table.Container>
              <DataTable
                aria-label={`Runs for ${benchmark.name}`}
                columns={[
                  {
                    id: 'date',
                    header: 'Date',
                    field: 'name',
                    rowHeader: true,
                    renderCell: row => {
                      return (
                        <Link href={getBenchmarkRunHref(benchmark.id, row.name)}>
                          <time dateTime={row.name}>{row.name}</time>
                        </Link>
                      )
                    },
                  },
                  {
                    id: 'results',
                    header: 'Results',
                    field: 'resultCount',
                    align: 'end',
                  },
                  {
                    id: 'checks',
                    header: 'Checks',
                    field: 'checks',
                    align: 'end',
                  },
                ]}
                data={runs}
              />
            </Table.Container>
          ) : (
            <Blankslate border>
              <Blankslate.Heading as="h3">No runs</Blankslate.Heading>
              <Blankslate.Description>No results have been recorded for this benchmark yet.</Blankslate.Description>
            </Blankslate>
          )}
        </section>
      ) : (
        <section aria-labelledby="performance-heading" className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="performance-heading" className="text-title-small">
              {capability ? 'Capability performance' : 'Capability overview'}
            </h2>
            <span className="text-body-small text-muted">
              {scenarios.size} scenarios, {benchmark.models.length} models
            </span>
          </div>
          {results && (!capability || capabilityResults) ? (
            <>
              <p className="text-body-small text-muted">
                Latest results:{' '}
                <Link href={getBenchmarkRunHref(benchmark.id, results.date)}>
                  <time dateTime={results.date}>{results.date}</time>
                </Link>
                . Benchmark values are followed by the percent change from Control in parentheses.
              </p>
              <CapabilityPerformance
                benchmark={benchmark}
                results={results}
                capabilityResults={capabilityResults}
                getCapabilityHref={capabilityId => {
                  return `/benchmarks/${benchmark.id}/capabilities/${capabilityId}` as Route
                }}
                getScenarioAction={scenarioId => {
                  return {
                    label: 'View scenario',
                    href: `/scenarios/${scenarioId}` as Route,
                  }
                }}
              />
            </>
          ) : (
            <Blankslate border>
              <Blankslate.Heading as="h3">No results yet</Blankslate.Heading>
              <Blankslate.Description>
                {capability
                  ? 'No results have been recorded for this capability in the latest run.'
                  : 'No results have been recorded for this benchmark yet.'}
              </Blankslate.Description>
            </Blankslate>
          )}
        </section>
      )}
    </BenchmarkLayout>
  )
}
