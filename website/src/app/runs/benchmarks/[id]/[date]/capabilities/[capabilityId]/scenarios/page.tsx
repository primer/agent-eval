import {
  generateBenchmarkRunCapabilityParams,
  getBenchmarkRunPageProps,
} from '../../../../../../../../benchmark-run-page-data'
import {RunPage} from '../../../../../../components/RunPage'

export const dynamicParams = false

export default async function Page({
  params,
}: {
  params: Promise<{
    id: string
    date: string
    capabilityId: string
  }>
}) {
  const {id, date, capabilityId} = await params
  return <RunPage {...await getBenchmarkRunPageProps({id, date, capabilityId, tab: 'scenarios'})} />
}

export async function generateStaticParams() {
  return generateBenchmarkRunCapabilityParams()
}
