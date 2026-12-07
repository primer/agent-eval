'use client'

import {CounterLabel, PageHeader, PageLayout} from '@primer/react'
import type {Experiment} from '../../../experiments'
import {ExperimentsTable} from '../../components/ResourceTables'

export function ExperimentsPage({experiments}: {experiments: Array<Experiment>}) {
  return (
    <PageLayout containerWidth="full">
      <PageLayout.Header>
        <PageHeader>
          <PageHeader.TitleArea>
            <PageHeader.Title as="h1" id="experiments-heading">
              Experiments
            </PageHeader.Title>
            <PageHeader.TrailingVisual>
              <CounterLabel>{experiments.length}</CounterLabel>
            </PageHeader.TrailingVisual>
          </PageHeader.TitleArea>
          <PageHeader.Description>
            Compare how treatments change agent behavior across models and scenarios.
          </PageHeader.Description>
        </PageHeader>
      </PageLayout.Header>
      <PageLayout.Content as="div">
        <ExperimentsTable experiments={experiments} labelledBy="experiments-heading" />
      </PageLayout.Content>
    </PageLayout>
  )
}
