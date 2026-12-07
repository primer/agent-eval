'use client'

import {Breadcrumbs, Label, PageHeader, PageLayout} from '@primer/react'
import {Blankslate} from '@primer/react/experimental'
import {ChecklistIcon, ChevronDownIcon, FileCodeIcon} from '@primer/octicons-react'
import type {Route} from 'next'
import NextLink from 'next/link'
import type {Benchmark} from '../../../../benchmarks'
import type {Experiment} from '../../../../experiments'
import {Link} from '../../../../components/Link'
import type {Scenario} from '../../../../scenarios'
import classes from './Page.module.css'

type Props = {
  scenario: Scenario
  experiments: Array<Experiment>
  benchmarks: Array<Benchmark>
}

function FileDisclosure({path, contents}: {path: string; contents: string | null}) {
  return (
    <details className={classes.disclosure}>
      <summary className={classes.summary}>
        <ChevronDownIcon aria-hidden="true" className={classes.chevron} size={12} />
        <FileCodeIcon aria-hidden="true" size={12} />
        <code>{path}</code>
      </summary>
      {contents === null ? (
        <p className="text-body-small text-muted m-0 mt-2">No text preview is available for this file.</p>
      ) : (
        <pre className="text-code-block bg-muted border border-default rounded-md m-0 mt-2 p-3 overflow-x-auto">
          <code>{contents}</code>
        </pre>
      )}
    </details>
  )
}

function Checks({checks}: {checks: Scenario['checks']}) {
  if (checks.length === 0) {
    return (
      <Blankslate border>
        <Blankslate.Visual>
          <ChecklistIcon size="medium" />
        </Blankslate.Visual>
        <Blankslate.Heading as="h3">No checks</Blankslate.Heading>
        <Blankslate.Description>This scenario does not configure any checks.</Blankslate.Description>
      </Blankslate>
    )
  }

  return (
    <ul className="list-none m-0 p-0 border border-default rounded-md divide-y divide-default">
      {checks.map(check => {
        return (
          <li className="flex flex-col gap-1 px-4 py-3" key={check.name}>
            <div className="flex items-start gap-2">
              <span className="flex items-center h-[1lh] text-body-medium text-muted">
                <ChecklistIcon aria-hidden="true" size={16} />
              </span>
              <div className="flex flex-col min-w-0">
                <h3 className="text-body-medium font-semibold m-0">{check.name}</h3>
                {check.description ? <p className="text-body-small text-muted m-0">{check.description}</p> : null}
              </div>
            </div>
            {check.files.length > 0 ? (
              <div className="flex flex-col pl-6">
                {check.files.map(file => {
                  return <FileDisclosure contents={file.contents} key={file.path} path={file.path} />
                })}
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

function UsedIn({
  title,
  items,
  empty,
}: {
  title: string
  items: Array<{id: string; name: string; href: Route}>
  empty: string
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-body-medium font-semibold m-0">{title}</h2>
      {items.length > 0 ? (
        <ul className="list-none m-0 p-0 flex flex-col gap-1 text-body-small">
          {items.map(item => {
            return (
              <li key={item.id}>
                <Link href={item.href}>{item.name}</Link>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-body-small text-muted m-0">{empty}</p>
      )}
    </section>
  )
}

export function Page({scenario, experiments, benchmarks}: Props) {
  return (
    <PageLayout containerWidth="full">
      <PageLayout.Header>
        <PageHeader>
          <PageHeader.ContextArea hidden={false}>
            <Breadcrumbs>
              <Breadcrumbs.Item as={NextLink} href="/scenarios">
                Scenarios
              </Breadcrumbs.Item>
              <Breadcrumbs.Item selected>{scenario.id}</Breadcrumbs.Item>
            </Breadcrumbs>
          </PageHeader.ContextArea>
          <PageHeader.TitleArea>
            <PageHeader.Title as="h1">{scenario.id}</PageHeader.Title>
          </PageHeader.TitleArea>
          {scenario.description ? <PageHeader.Description>{scenario.description}</PageHeader.Description> : null}
        </PageHeader>
      </PageLayout.Header>
      <PageLayout.Content as="div">
        <div className="flex flex-col gap-8">
          <section aria-labelledby="prompt-heading" className="flex flex-col gap-2">
            <h2 className="text-title-small m-0" id="prompt-heading">
              Prompt
            </h2>
            <p className="text-body-medium m-0 max-w-[80ch] whitespace-pre-wrap">{scenario.prompt}</p>
          </section>
          <section aria-labelledby="checks-heading" className="flex flex-col gap-2">
            <h2 className="text-title-small m-0" id="checks-heading">
              Checks
            </h2>
            <Checks checks={scenario.checks} />
          </section>
          <section aria-labelledby="config-heading" className="flex flex-col gap-2">
            <h2 className="text-title-small m-0" id="config-heading">
              Configuration
            </h2>
            <FileDisclosure contents={scenario.config} path="scenario.config.ts" />
          </section>
        </div>
      </PageLayout.Content>
      <PageLayout.Pane position="end" aria-label="Scenario details">
        <div className="flex flex-col gap-6">
          {scenario.tags.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h2 className="text-body-medium font-semibold m-0">Tags</h2>
              <ul className="list-none m-0 p-0 flex flex-wrap gap-1">
                {scenario.tags.map(tag => {
                  return (
                    <li key={tag}>
                      <Label>{tag}</Label>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
          <UsedIn
            empty="Not used in any benchmarks."
            items={benchmarks.map(benchmark => {
              return {
                id: benchmark.id,
                name: benchmark.name,
                href: `/benchmarks/${benchmark.id}` as Route,
              }
            })}
            title="Benchmarks"
          />
          <UsedIn
            empty="Not used in any experiments."
            items={experiments.map(experiment => {
              return {
                id: experiment.id,
                name: experiment.name,
                href: `/experiments/${experiment.id}` as Route,
              }
            })}
            title="Experiments"
          />
        </div>
      </PageLayout.Pane>
    </PageLayout>
  )
}
