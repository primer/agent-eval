import {generateBenchmarkRunParams, getBenchmarkRunPageProps} from '../../../../../benchmark-run-page-data'
import {RunPage} from '../../../../runs/components/RunPage'

export const dynamicParams = false

export default async function BenchmarkRunCompatibilityPage({
  params,
}: {
  params: Promise<{
    id: string
    date: string
  }>
}) {
  const {id, date} = await params
  return <RunPage {...await getBenchmarkRunPageProps({id, date, tab: 'scenarios'})} />
}

export async function generateStaticParams() {
  return generateBenchmarkRunParams()
}
