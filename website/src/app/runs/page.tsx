import {listAllRuns} from '../../run-list'
import {RunsPage} from './components/RunsPage'

export const metadata = {
  title: 'Runs',
}

export default async function Page() {
  const runs = await listAllRuns()
  return <RunsPage runs={runs} />
}
