import type {Route} from 'next'

type RunKind = 'benchmarks' | 'experiments'

function getRunHref(kind: RunKind, id: string, date: string): Route {
  return `/runs/${kind}/${id}/${date}` as Route
}

function getBenchmarkRunHref(id: string, date: string): Route {
  return getRunHref('benchmarks', id, date)
}

function getExperimentRunHref(id: string, date: string): Route {
  return getRunHref('experiments', id, date)
}

export {getBenchmarkRunHref, getExperimentRunHref, getRunHref}
export type {RunKind}
