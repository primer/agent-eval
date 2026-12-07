'use client'

import {CounterLabel, Label, PageHeader, PageLayout} from '@primer/react'
import {Blankslate, DataTable, Table} from '@primer/react/experimental'
import {Link} from '../../../components/Link'
import type {RunSummary} from '../../../run-list'

const KIND_LABELS: Record<RunSummary['kind'], string> = {
  benchmarks: 'Benchmark',
  experiments: 'Experiment',
}

export function RunsPage({runs}: {runs: Array<RunSummary>}) {
  return (
    <PageLayout containerWidth="full">
      <PageLayout.Header>
        <PageHeader>
          <PageHeader.TitleArea>
            <PageHeader.Title as="h1" id="runs-heading">
              Runs
            </PageHeader.Title>
            <PageHeader.TrailingVisual>
              <CounterLabel>{runs.length}</CounterLabel>
            </PageHeader.TrailingVisual>
          </PageHeader.TitleArea>
          <PageHeader.Description>Every recorded benchmark and experiment run, newest first.</PageHeader.Description>
        </PageHeader>
      </PageLayout.Header>
      <PageLayout.Content as="div">
        {runs.length > 0 ? (
          <Table.Container>
            <DataTable
              aria-labelledby="runs-heading"
              columns={[
                {
                  id: 'date',
                  header: 'Run',
                  field: 'date',
                  rowHeader: true,
                  renderCell: row => {
                    return (
                      <Link href={row.href}>
                        <time dateTime={row.date}>{row.date}</time>
                      </Link>
                    )
                  },
                },
                {
                  id: 'resource',
                  header: 'Source',
                  field: 'resource',
                  renderCell: row => {
                    return <Link href={row.resource.href}>{row.resource.name}</Link>
                  },
                },
                {
                  id: 'kind',
                  header: 'Kind',
                  field: 'kind',
                  renderCell: row => {
                    return (
                      <Label variant={row.kind === 'benchmarks' ? 'accent' : 'done'}>{KIND_LABELS[row.kind]}</Label>
                    )
                  },
                },
                {
                  id: 'results',
                  header: 'Results',
                  field: 'resultCount',
                  align: 'end',
                },
                {
                  id: 'checks',
                  header: 'Checks',
                  field: 'checks',
                  align: 'end',
                },
              ]}
              data={runs}
            />
          </Table.Container>
        ) : (
          <Blankslate border>
            <Blankslate.Heading as="h2">No runs</Blankslate.Heading>
            <Blankslate.Description>No benchmark or experiment results have been recorded yet.</Blankslate.Description>
          </Blankslate>
        )}
      </PageLayout.Content>
    </PageLayout>
  )
}
