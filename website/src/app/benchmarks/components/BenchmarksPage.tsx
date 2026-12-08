'use client'

import {CounterLabel, PageHeader, PageLayout} from '@primer/react'
import type {Benchmark} from '../../../benchmarks'
import {BenchmarksTable} from '../../components/ResourceTables'

export function BenchmarksPage({benchmarks}: {benchmarks: Array<Benchmark>}) {
  return (
    <PageLayout containerWidth="full">
      <PageLayout.Header>
        <PageHeader>
          <PageHeader.TitleArea>
            <PageHeader.Title as="h1" id="benchmarks-heading">
              Benchmarks
            </PageHeader.Title>
            <PageHeader.TrailingVisual>
              <CounterLabel>{benchmarks.length}</CounterLabel>
            </PageHeader.TrailingVisual>
          </PageHeader.TitleArea>
          <PageHeader.Description>
            Explore agent performance across capabilities, scenarios, and models.
          </PageHeader.Description>
        </PageHeader>
      </PageLayout.Header>
      <PageLayout.Content as="div">
        <BenchmarksTable benchmarks={benchmarks} labelledBy="benchmarks-heading" />
      </PageLayout.Content>
    </PageLayout>
  )
}
