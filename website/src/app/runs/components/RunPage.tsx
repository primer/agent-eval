'use client'

import {ListUnorderedIcon, BeakerIcon} from '@primer/octicons-react'
import {Blankslate} from '@primer/react/experimental'
import type {Route} from 'next'
import type {BenchmarkPageResults} from '../../../benchmark-results'
import type {Benchmark} from '../../../benchmarks'
import {getBenchmarkRunHref} from '../../../run-routes'
import {getScenarioAnchor} from '../../../scenario-anchor'
import {RunResults, type PreparedRunDetails} from '../../components/RunDetailsView'
import {BenchmarkLayout} from '../../benchmarks/[id]/components/BenchmarkLayout'
import {CapabilityPerformance} from '../../benchmarks/[id]/components/CapabilityPerformance'

export type RunPageProps = {
  benchmark: Benchmark
  date: string
  runCount: number
  capabilityId?: string
  scenarioCount: number
  content:
    | {
        type: 'overview'
        results: BenchmarkPageResults | null
      }
    | {
        type: 'scenarios'
        run: PreparedRunDetails
      }
}

export function RunPage({benchmark, date, capabilityId, scenarioCount, content}: RunPageProps) {
  const capability = benchmark.capabilities.find(item => {
    return item.id === capabilityId
  })
  const benchmarkHref = `/benchmarks/${benchmark.id}` as Route
  const runHref = getBenchmarkRunHref(benchmark.id, date)
  const scopeHref = capability ? `${runHref}/capabilities/${capability.id}` : runHref
  const suffix = content.type === 'scenarios' ? '/scenarios' : ''

  return (
    <BenchmarkLayout
      benchmark={benchmark}
      capability={capability}
      navigation={{
        allHref: `${runHref}${suffix}` as Route,
        allCurrent: !capability,
        getCapabilityHref: id => {
          return `${runHref}/capabilities/${id}${suffix}` as Route
        },
      }}
      tabs={[
        {
          id: 'overview',
          label: 'Overview',
          href: scopeHref as Route,
          icon: ListUnorderedIcon,
        },
        {
          id: 'scenarios',
          label: 'Scenarios',
          href: `${scopeHref}/scenarios` as Route,
          icon: BeakerIcon,
          counter: scenarioCount,
        },
      ]}
      tabsLabel="Run views"
      currentTab={content.type}
      breadcrumbs={[
        {
          label: 'Runs',
          href: '/runs',
        },
        {
          label: benchmark.name,
          href: benchmarkHref,
        },
        ...(capability
          ? [
              {
                label: date,
                href: runHref as Route,
              },
            ]
          : []),
      ]}
      title={capability ? capability.name : <time dateTime={date}>{date}</time>}
      description={
        capability
          ? `Capability results from the ${date} run of ${benchmark.name}.`
          : `Benchmark run for ${benchmark.name}.`
      }
    >
      {content.type === 'scenarios' ? (
        <RunResults run={content.run} />
      ) : (
        <RunOverview
          benchmark={benchmark}
          results={content.results}
          capability={capability}
          runHref={runHref}
          scopeHref={scopeHref}
        />
      )}
    </BenchmarkLayout>
  )
}

function RunOverview({
  benchmark,
  results,
  capability,
  runHref,
  scopeHref,
}: {
  benchmark: Benchmark
  results: BenchmarkPageResults | null
  capability?: Benchmark['capabilities'][number]
  runHref: string
  scopeHref: string
}) {
  const capabilityResults = results?.capabilities.find(item => {
    return item.id === capability?.id
  })

  return (
    <section aria-labelledby="run-performance-heading" className="flex min-w-0 flex-col gap-4">
      <h2 id="run-performance-heading" className="text-title-small">
        {capability ? 'Capability performance' : 'Capability overview'}
      </h2>
      {results && (!capability || capabilityResults) ? (
        <>
          <p className="text-body-small text-muted">
            Benchmark values are followed by the percent change from Control in parentheses.
          </p>
          <CapabilityPerformance
            benchmark={benchmark}
            results={results}
            capabilityResults={capabilityResults}
            getCapabilityHref={id => {
              return `${runHref}/capabilities/${id}` as Route
            }}
            getScenarioAction={scenarioId => {
              return {
                label: 'View results',
                href: `${scopeHref}/scenarios${getScenarioAnchor(scenarioId, capability?.id).fragment}` as Route,
              }
            }}
          />
        </>
      ) : (
        <Blankslate border>
          <Blankslate.Heading as="h3">No results</Blankslate.Heading>
          <Blankslate.Description>
            {capability
              ? 'No results have been recorded for this capability in this run.'
              : 'No results have been recorded in this run.'}
          </Blankslate.Description>
        </Blankslate>
      )}
    </section>
  )
}
