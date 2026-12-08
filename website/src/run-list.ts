import 'server-only'
import type {Route} from 'next'
import {listBenchmarkRuns} from './benchmark-results'
import {list as listBenchmarks} from './benchmarks'
import {formatChecks, summarizeTrials} from './check-results'
import {list as listExperiments} from './experiments'
import {getRunHref, type RunKind} from './run-routes'
import {list as listExperimentRuns} from './runs'

type RunSummary = {
  id: string
  kind: RunKind
  date: string
  href: Route
  resource: {
    id: string
    name: string
    href: Route
  }
  resultCount: number
  checks: string
}

async function listAllRuns(): Promise<Array<RunSummary>> {
  const [benchmarks, experiments, experimentRuns] = await Promise.all([
    listBenchmarks(),
    listExperiments(),
    listExperimentRuns(),
  ])
  const benchmarkRuns = await Promise.all(
    benchmarks.map(async benchmark => {
      const runs = await listBenchmarkRuns(benchmark.id)
      return runs.map((run): RunSummary => {
        const trials = [...run.output.trials.values()]
        return {
          id: `benchmarks/${benchmark.id}/${run.name}`,
          kind: 'benchmarks',
          date: run.name,
          href: getRunHref('benchmarks', benchmark.id, run.name),
          resource: {
            id: benchmark.id,
            name: benchmark.name,
            href: `/benchmarks/${benchmark.id}` as Route,
          },
          resultCount: trials.length,
          checks: formatChecks(summarizeTrials(trials)),
        }
      })
    }),
  )
  const experimentNames = new Map(
    experiments.map(experiment => {
      return [experiment.id, experiment.name]
    }),
  )

  return [
    ...benchmarkRuns.flat(),
    ...experimentRuns.map((run): RunSummary => {
      const trials = [...run.output.trials.values()]
      return {
        id: `experiments/${run.experimentId}/${run.name}`,
        kind: 'experiments',
        date: run.name,
        href: getRunHref('experiments', run.experimentId, run.name),
        resource: {
          id: run.experimentId,
          name: experimentNames.get(run.experimentId) ?? run.experimentId,
          href: `/experiments/${run.experimentId}` as Route,
        },
        resultCount: trials.length,
        checks: formatChecks(summarizeTrials(trials)),
      }
    }),
  ].toSorted((a, b) => {
    return b.date.localeCompare(a.date) || a.resource.name.localeCompare(b.resource.name)
  })
}

export {listAllRuns}
export type {RunSummary}
