import {BenchmarksPage} from './components/BenchmarksPage'
import {list as listBenchmarks} from '../../benchmarks'

export const metadata = {
  title: 'Benchmarks',
}

export default async function Page() {
  const benchmarks = await listBenchmarks()
  return <BenchmarksPage benchmarks={benchmarks} />
}
