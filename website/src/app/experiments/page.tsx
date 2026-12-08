import {ExperimentsPage} from './components/ExperimentsPage'
import {list as listExperiments} from '../../experiments'

export const metadata = {
  title: 'Experiments',
}

export default async function Page() {
  const experiments = await listExperiments()
  return <ExperimentsPage experiments={experiments} />
}
