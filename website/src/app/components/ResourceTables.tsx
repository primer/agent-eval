'use client'

import {DataTable, Table} from '@primer/react/experimental'
import type {Benchmark} from '../../benchmarks'
import type {Experiment} from '../../experiments'
import {Link} from '../../components/Link'
import type {ScenarioSummary} from '../../scenarios'

type ResourceTableProps = {
  /** ID of the element that labels the table, usually the page heading */
  labelledBy: string
}

export function ScenariosTable({
  scenarios,
  labelledBy,
}: ResourceTableProps & {
  scenarios: Array<ScenarioSummary>
}) {
  return (
    <Table.Container>
      <DataTable
        aria-labelledby={labelledBy}
        columns={[
          {
            id: 'id',
            header: 'ID',
            field: 'id',
            rowHeader: true,
            maxWidth: '40ch',
            renderCell: row => <Link href={`/scenarios/${row.id}`}>{row.id}</Link>,
          },
          {id: 'prompt', header: 'Prompt', field: 'prompt', maxWidth: '1fr'},
        ]}
        data={scenarios}
      />
    </Table.Container>
  )
}

export function ExperimentsTable({
  experiments,
  labelledBy,
}: ResourceTableProps & {
  experiments: Array<Experiment>
}) {
  return (
    <Table.Container>
      <DataTable
        aria-labelledby={labelledBy}
        columns={[
          {
            id: 'name',
            header: 'Name',
            field: 'name',
            rowHeader: true,
            maxWidth: '40ch',
            renderCell: row => <Link href={`/experiments/${row.id}`}>{row.name}</Link>,
          },
          {id: 'description', header: 'Description', field: 'description', maxWidth: '60ch'},
          {id: 'models', header: 'Models', field: 'models', align: 'end'},
          {id: 'scenarios', header: 'Scenarios', field: 'scenarios', align: 'end'},
        ]}
        data={experiments.map(experiment => ({
          id: experiment.id,
          name: experiment.name,
          description: experiment.description,
          models: experiment.models.length,
          scenarios: experiment.scenarios.length,
        }))}
      />
    </Table.Container>
  )
}

export function BenchmarksTable({
  benchmarks,
  labelledBy,
}: ResourceTableProps & {
  benchmarks: Array<Benchmark>
}) {
  return (
    <Table.Container>
      <DataTable
        aria-labelledby={labelledBy}
        columns={[
          {
            id: 'name',
            header: 'Name',
            field: 'name',
            rowHeader: true,
            maxWidth: '40ch',
            renderCell: row => {
              return <Link href={`/benchmarks/${row.id}`}>{row.name}</Link>
            },
          },
          {id: 'description', header: 'Description', field: 'description', maxWidth: '60ch'},
          {id: 'models', header: 'Models', field: 'models', align: 'end'},
          {id: 'capabilities', header: 'Capabilities', field: 'capabilities', align: 'end'},
          {id: 'scenarios', header: 'Scenarios', field: 'scenarios', align: 'end'},
        ]}
        data={benchmarks.map(benchmark => ({
          id: benchmark.id,
          name: benchmark.name,
          description: benchmark.description,
          models: benchmark.models.length,
          capabilities: benchmark.capabilities.length,
          scenarios: new Set(
            benchmark.capabilities.flatMap(capability => {
              return capability.scenarios.map(scenario => {
                return scenario.id
              })
            }),
          ).size,
        }))}
      />
    </Table.Container>
  )
}
