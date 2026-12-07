import 'server-only'
import type {Route} from 'next'
import {notFound} from 'next/navigation'
import {get as getBenchmark, list as listBenchmarks} from './benchmarks'
import {getBenchmarkPageResults, getBenchmarkRun, listBenchmarkRuns} from './benchmark-results'
import {createBenchmarkRunDetails} from './run-details'
import {prepareRunDetails} from './app/components/RunDetailsPage'
import type {RunPageProps} from './app/runs/components/RunPage'

const EMPTY_PARAM = '__no-runs__'

async function getBenchmarkRunPageProps({
  id,
  date,
  capabilityId,
  tab,
}: {
  id: string
  date: string
  capabilityId?: string
  tab: RunPageProps['content']['type']
}): Promise<RunPageProps> {
  if (date === EMPTY_PARAM) {
    notFound()
  }
  const [benchmark, runs, run] = await Promise.all([getBenchmark(id), listBenchmarkRuns(id), getBenchmarkRun(id, date)])
  if (!run) {
    notFound()
  }
  if (
    capabilityId !== undefined &&
    !benchmark.capabilities.some(capability => {
      return capability.id === capabilityId
    })
  ) {
    notFound()
  }

  const trials = [...run.output.trials.values()].filter(trial => {
    return capabilityId === undefined || trial.capabilityId === capabilityId
  })
  const scenarioCount = new Set(
    trials.map(trial => {
      return JSON.stringify([trial.capabilityId, trial.scenarioId])
    }),
  ).size
  const base = {
    benchmark,
    date,
    runCount: runs.length,
    capabilityId,
    scenarioCount,
  }

  if (tab === 'overview') {
    const results = getBenchmarkPageResults(run)
    return {
      ...base,
      content: {
        type: 'overview',
        results,
      },
    }
  }

  const details = prepareRunDetails({
    resource: {
      id: benchmark.id,
      name: benchmark.name,
      collectionLabel: 'Benchmarks',
      collectionHref: '/benchmarks',
      href: `/benchmarks/${benchmark.id}` as Route,
    },
    run: await createBenchmarkRunDetails(run),
  })
  return {
    ...base,
    content: {
      type: 'scenarios',
      run: {
        ...details,
        results: details.results.filter(result => {
          return capabilityId === undefined || result.capability?.id === capabilityId
        }),
      },
    },
  }
}

async function listBenchmarkRunParams() {
  const benchmarks = await listBenchmarks()
  const params = (
    await Promise.all(
      benchmarks.map(async benchmark => {
        const runs = await listBenchmarkRuns(benchmark.id)
        return runs.map(run => {
          return {
            benchmark,
            id: benchmark.id,
            date: run.name,
          }
        })
      }),
    )
  ).flat()
  return params
}

async function generateBenchmarkRunParams() {
  const params = (await listBenchmarkRunParams()).map(({id, date}) => {
    return {
      id,
      date,
    }
  })
  return params.length > 0 ? params : [{id: EMPTY_PARAM, date: EMPTY_PARAM}]
}

async function generateBenchmarkRunCapabilityParams() {
  const params = (await listBenchmarkRunParams()).flatMap(({benchmark, id, date}) => {
    return benchmark.capabilities.map(capability => {
      return {
        id,
        date,
        capabilityId: capability.id,
      }
    })
  })
  return params.length > 0 ? params : [{id: EMPTY_PARAM, date: EMPTY_PARAM, capabilityId: EMPTY_PARAM}]
}

export {generateBenchmarkRunCapabilityParams, generateBenchmarkRunParams, getBenchmarkRunPageProps}
