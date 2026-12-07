'use client'

import {CounterLabel, PageHeader, PageLayout} from '@primer/react'
import type {ScenarioSummary} from '../../../scenarios'
import {ScenariosTable} from '../../components/ResourceTables'

export function ScenariosPage({scenarios}: {scenarios: Array<ScenarioSummary>}) {
  return (
    <PageLayout containerWidth="full">
      <PageLayout.Header>
        <PageHeader>
          <PageHeader.TitleArea>
            <PageHeader.Title as="h1" id="scenarios-heading">
              Scenarios
            </PageHeader.Title>
            <PageHeader.TrailingVisual>
              <CounterLabel>{scenarios.length}</CounterLabel>
            </PageHeader.TrailingVisual>
          </PageHeader.TitleArea>
          <PageHeader.Description>
            Tasks that agents complete, each with a prompt and checks that grade the result.
          </PageHeader.Description>
        </PageHeader>
      </PageLayout.Header>
      <PageLayout.Content as="div">
        <ScenariosTable scenarios={scenarios} labelledBy="scenarios-heading" />
      </PageLayout.Content>
    </PageLayout>
  )
}
