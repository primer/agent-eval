import {getBenchmarkPageData} from '../../../../benchmark-page-data'
import {list} from '../../../../benchmarks'
import {Page} from '../components/Page'

export const dynamicParams = false

export default async function BenchmarkRunsPage({
  params,
}: {
  params: Promise<{
    id: string
  }>
}) {
  const {id} = await params
  const {benchmark, results, runs} = await getBenchmarkPageData(id)

  return <Page benchmark={benchmark} results={results} runs={runs} tab="runs" />
}

export async function generateStaticParams() {
  const benchmarks = await list()
  return benchmarks.map(benchmark => {
    return {
      id: benchmark.id,
    }
  })
}
