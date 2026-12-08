import {ScenariosPage} from './components/ScenariosPage'
import {list as listScenarios} from '../../scenarios'

export const metadata = {title: 'Scenarios'}

export default async function Page() {
  const scenarios = await listScenarios()
  return <ScenariosPage scenarios={scenarios} />
}
