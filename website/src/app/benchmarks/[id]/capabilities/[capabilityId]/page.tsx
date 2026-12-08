import {notFound} from 'next/navigation'
import {getBenchmarkPageData} from '../../../../../benchmark-page-data'
import {list} from '../../../../../benchmarks'
import {Page} from '../../components/Page'

export const dynamicParams = false

export default async function CapabilityPage({
  params,
}: {
  params: Promise<{
    id: string
    capabilityId: string
  }>
}) {
  const {id, capabilityId} = await params
  const {benchmark, results, runs} = await getBenchmarkPageData(id)
  if (
    !benchmark.capabilities.some(capability => {
      return capability.id === capabilityId
    })
  ) {
    notFound()
  }

  return <Page benchmark={benchmark} results={results} runs={runs} capabilityId={capabilityId} />
}

export async function generateStaticParams() {
  const benchmarks = await list()
  return benchmarks.flatMap(benchmark => {
    return benchmark.capabilities.map(capability => {
      return {
        id: benchmark.id,
        capabilityId: capability.id,
      }
    })
  })
}
