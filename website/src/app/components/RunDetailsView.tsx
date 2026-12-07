'use client'

import {Breadcrumbs, Button, FormControl, Label, PageHeader, PageLayout, Select, UnderlineNav} from '@primer/react'
import {Blankslate, DataTable, Table} from '@primer/react/experimental'
import type {RunDetails, TranscriptEntry} from '../../run-details'
import {CheckIcon, DotFillIcon, ToolsIcon, XIcon} from '@primer/octicons-react'
import {RunInsights} from './RunInsights'
import {loadTrialDetails, loadTrialTranscript} from '../../run-data-client'
import type {Route} from 'next'
import Link from 'next/link'
import {lazy, Suspense, useEffect, useId, useState, type ReactNode} from 'react'
import {getScenarioAnchor} from '../../scenario-anchor'
import {JudgeResults} from './JudgeResults'
import {CheckResults} from './CheckResults'
import {RunDetailsLoading, type ResultTab} from './RunDetailsLoading'
import {UiWalkthrough} from './UiWalkthrough'
import {FileExplorer} from './FileExplorer'
import type {FilePreviewReference} from '../../file-preview'
import type {WorkspaceFiles} from '../../workspace-files'

const Transcript = lazy(async () => {
  const module = await import('./Transcript')
  return {default: module.Transcript}
})

type RunResult = Omit<RunDetails['results'][number], 'workspace'> & {
  workspace: WorkspaceFiles<FilePreviewReference>
}

type ScenarioResultGroup = {
  id: string
  scenarioId: string
  capability?: RunResult['capability']
  results: [RunResult, ...Array<RunResult>]
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${milliseconds} ms`
  }

  return `${(milliseconds / 1000).toFixed(1)} s`
}

type TranscriptToolCall = NonNullable<TranscriptEntry['toolCall']>

function ToolSection({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: (headingId: string) => ReactNode
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 min-w-0">
      <div>
        <h3 className="text-title-small m-0" id={headingId}>
          {title}
        </h3>
        <p className="text-body-small text-muted mt-1 mb-0">{description}</p>
      </div>
      {children(headingId)}
    </section>
  )
}

function ToolsBlankslate({heading, description}: {heading: string; description: string}) {
  return (
    <Blankslate border>
      <Blankslate.Visual>
        <ToolsIcon size="medium" />
      </Blankslate.Visual>
      <Blankslate.Heading as="h3">{heading}</Blankslate.Heading>
      <Blankslate.Description>{description}</Blankslate.Description>
    </Blankslate>
  )
}

function ToolContent({content, label}: {content: string | undefined; label: string}) {
  if (content === undefined) {
    return <span className="text-muted">Not recorded</span>
  }
  if (content.length === 0) {
    return <span className="text-muted">Empty</span>
  }
  return (
    <details>
      <summary className="cursor-pointer">{label}</summary>
      <pre className="m-0 mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words text-body-small">{content}</pre>
    </details>
  )
}

function ToolStatus({status}: {status: TranscriptToolCall['status']}) {
  const {icon: Icon, color} =
    status === 'Completed successfully'
      ? {icon: CheckIcon, color: 'text-success'}
      : status === 'Failed'
        ? {icon: XIcon, color: 'text-danger'}
        : {icon: DotFillIcon, color: 'text-attention'}
  return (
    <span className="flex items-center gap-2">
      <span className={color}>
        <Icon aria-hidden="true" />
      </span>
      {status}
    </span>
  )
}

export function ToolCalls({entries}: {entries: Array<TranscriptEntry>}) {
  const calls = entries.flatMap(entry => {
    return entry.toolCall ? [{id: entry.id, ...entry.toolCall}] : []
  })
  if (calls.length === 0) {
    return (
      <ToolsBlankslate
        heading="No tool call details"
        description="No tool call details were recorded for this trial."
      />
    )
  }
  return (
    <ToolSection title="Tool calls" description="Each call in the order the agent made it.">
      {headingId => {
        return (
          <Table.Container>
            <DataTable
              aria-labelledby={headingId}
              data={calls}
              columns={[
                {
                  header: 'Tool',
                  field: 'name',
                  rowHeader: true,
                  minWidth: '10ch',
                  maxWidth: '20ch',
                  renderCell: call => {
                    return <code className="break-words">{call.name}</code>
                  },
                },
                {
                  header: 'Arguments',
                  field: 'arguments',
                  maxWidth: '1fr',
                  renderCell: call => {
                    return <ToolContent content={call.arguments} label="View arguments" />
                  },
                },
                {
                  header: 'Status',
                  field: 'status',
                  maxWidth: '26ch',
                  renderCell: call => {
                    return <ToolStatus status={call.status} />
                  },
                },
                {
                  header: 'Output',
                  field: 'output',
                  maxWidth: '1fr',
                  renderCell: call => {
                    return <ToolContent content={call.output} label="View output" />
                  },
                },
              ]}
            />
          </Table.Container>
        )
      }}
    </ToolSection>
  )
}

function AsyncContent<T>({
  url,
  load,
  label,
  fallback,
  children,
}: {
  url: string
  load: (url: string) => Promise<T>
  label: string
  fallback: ReactNode
  children: (data: T) => ReactNode
}) {
  const [state, setState] = useState<
    {status: 'loading'} | {status: 'loaded'; data: T} | {status: 'error'; message: string}
  >({status: 'loading'})
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    load(url).then(
      data => {
        if (active) {
          setState({status: 'loaded', data})
        }
      },
      error => {
        if (active) {
          setState({status: 'error', message: error instanceof Error ? error.message : String(error)})
        }
      },
    )
    return () => {
      active = false
    }
  }, [url, load, attempt])

  if (state.status === 'loading') {
    return fallback
  }
  if (state.status === 'error') {
    return (
      <div role="alert">
        <p>
          Could not load {label}: {state.message}
        </p>
        <Button
          onClick={() => {
            setState({status: 'loading'})
            setAttempt(previous => {
              return previous + 1
            })
          }}
        >
          Retry
        </Button>
      </div>
    )
  }
  return children(state.data)
}

function ResultTabs({index, result}: {index: number; result: RunResult}) {
  const [selectedTab, setSelectedTab] = useState<ResultTab | 'code'>('walkthrough')
  const tabIds = {
    walkthrough: `result-${index}-walkthrough-tab`,
    checks: `result-${index}-checks-tab`,
    judges: `result-${index}-judges-tab`,
    transcript: `result-${index}-transcript-tab`,
    insights: `result-${index}-insights-tab`,
    code: `result-${index}-code-tab`,
  }
  const panelId = `result-${index}-${selectedTab}-panel`

  return (
    <section className="bg-default border border-default rounded-lg overflow-hidden">
      <UnderlineNav
        aria-label={`${result.capability ? `${result.capability.name} / ` : ''}${result.scenarioId} result details`}
      >
        <UnderlineNav.Item
          aria-current={selectedTab === 'walkthrough' ? 'page' : undefined}
          href={`#result-${index}-walkthrough-panel`}
          id={tabIds.walkthrough}
          onSelect={event => {
            event.preventDefault()
            setSelectedTab('walkthrough')
          }}
        >
          Walkthrough
        </UnderlineNav.Item>
        <UnderlineNav.Item
          aria-current={selectedTab === 'checks' ? 'page' : undefined}
          counter={result.counts.checks}
          href={`#result-${index}-checks-panel`}
          id={tabIds.checks}
          onSelect={event => {
            event.preventDefault()
            setSelectedTab('checks')
          }}
        >
          Checks
        </UnderlineNav.Item>
        <UnderlineNav.Item
          aria-current={selectedTab === 'judges' ? 'page' : undefined}
          counter={result.counts.judges}
          href={`#result-${index}-judges-panel`}
          id={tabIds.judges}
          onSelect={event => {
            event.preventDefault()
            setSelectedTab('judges')
          }}
        >
          Judges
        </UnderlineNav.Item>
        <UnderlineNav.Item
          aria-current={selectedTab === 'transcript' ? 'page' : undefined}
          counter={result.counts.transcript}
          href={`#result-${index}-transcript-panel`}
          id={tabIds.transcript}
          onSelect={event => {
            event.preventDefault()
            setSelectedTab('transcript')
          }}
        >
          Transcript
        </UnderlineNav.Item>
        <UnderlineNav.Item
          aria-current={selectedTab === 'insights' ? 'page' : undefined}
          counter={result.tools.length}
          href={`#result-${index}-insights-panel`}
          id={tabIds.insights}
          onSelect={event => {
            event.preventDefault()
            setSelectedTab('insights')
          }}
        >
          Insights
        </UnderlineNav.Item>
        <UnderlineNav.Item
          aria-current={selectedTab === 'code' ? 'page' : undefined}
          href={`#result-${index}-code-panel`}
          id={tabIds.code}
          onSelect={event => {
            event.preventDefault()
            setSelectedTab('code')
          }}
        >
          Code
        </UnderlineNav.Item>
      </UnderlineNav>
      <div aria-labelledby={tabIds[selectedTab]} className="p-4" id={panelId} role="region">
        {selectedTab === 'code' ? (
          <FileExplorer key={result.id} workspace={result.workspace} />
        ) : selectedTab === 'insights' ? (
          <AsyncContent
            key={result.transcriptUrl}
            url={result.transcriptUrl}
            load={loadTrialTranscript}
            label="insights"
            fallback={<RunDetailsLoading tab="insights" result={result} />}
          >
            {entries => {
              return (
                <div className="flex flex-col gap-8">
                  <RunInsights entries={entries} sessionDurationMs={result.sessionDurationMs} />
                  <ToolCalls entries={entries} />
                </div>
              )
            }}
          </AsyncContent>
        ) : selectedTab === 'transcript' ? (
          <div className="w-full max-w-4xl py-2">
            <AsyncContent
              key={result.transcriptUrl}
              url={result.transcriptUrl}
              load={loadTrialTranscript}
              label="transcript"
              fallback={<RunDetailsLoading tab="transcript" result={result} />}
            >
              {entries => {
                return (
                  <Suspense fallback={<RunDetailsLoading tab="transcript" result={result} />}>
                    <Transcript entries={entries} />
                  </Suspense>
                )
              }}
            </AsyncContent>
          </div>
        ) : (
          <AsyncContent
            key={result.detailsUrl}
            url={result.detailsUrl}
            load={loadTrialDetails}
            label="trial details"
            fallback={<RunDetailsLoading tab={selectedTab} result={result} />}
          >
            {details => {
              if (selectedTab === 'checks') {
                return <CheckResults checks={details.checks} />
              }
              if (selectedTab === 'judges') {
                return <JudgeResults judges={details.judges} />
              }
              return (
                <div className="w-full max-w-4xl">
                  <UiWalkthrough scenarioId={result.scenarioId} walkthrough={details.walkthrough} eager={index === 0} />
                </div>
              )
            }}
          </AsyncContent>
        )}
      </div>
    </section>
  )
}

function getModelValue(result: RunResult): string {
  return JSON.stringify([result.model, result.reasoningEffort ?? null])
}

function getModelLabel(result: RunResult): string {
  return result.reasoningEffort ? `${result.model} (${result.reasoningEffort})` : result.model
}

function getRunnerLabel(result: RunResult): string {
  return result.runner === 'copilot-sdk' ? 'Copilot SDK' : 'Copilot CLI'
}

function groupResultsByScenario(results: Array<RunResult>): Array<ScenarioResultGroup> {
  const groups = new Map<string, ScenarioResultGroup>()

  for (const result of results) {
    const id = JSON.stringify([result.capability?.id ?? null, result.scenarioId])
    const group = groups.get(id)
    if (group) {
      group.results.push(result)
    } else {
      groups.set(id, {
        id,
        scenarioId: result.scenarioId,
        capability: result.capability,
        results: [result],
      })
    }
  }

  return Array.from(groups.values()).toSorted((firstGroup, secondGroup) => {
    return (
      (firstGroup.capability?.name ?? '').localeCompare(secondGroup.capability?.name ?? '') ||
      firstGroup.scenarioId.localeCompare(secondGroup.scenarioId)
    )
  })
}

function MetricCard({
  title,
  value,
  unit,
  footnote,
}: {
  title: string
  value: ReactNode
  unit?: string
  footnote?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 border-thin border-default rounded-md p-4">
      <dt className="text-body-medium font-semibold">{title}</dt>
      <dd className="m-0 flex flex-col gap-2">
        <span className="flex items-baseline gap-1">
          <span className="text-title-medium">{value}</span>
          {unit ? <span className="text-body-medium text-muted">{unit}</span> : null}
        </span>
        {footnote ? <span className="text-caption text-muted">{footnote}</span> : null}
      </dd>
    </div>
  )
}

function ScenarioResults({
  group,
  index,
  showCapability,
}: {
  group: ScenarioResultGroup
  index: number
  showCapability: boolean
}) {
  const modelOptions = new Map<string, string>()
  for (const result of group.results) {
    modelOptions.set(getModelValue(result), getModelLabel(result))
  }
  const sortedModelOptions = Array.from(modelOptions).toSorted(([, firstLabel], [, secondLabel]) => {
    return firstLabel.localeCompare(secondLabel)
  })

  const [selectedModel, setSelectedModel] = useState(getModelValue(group.results[0]))
  const [selectedTreatment, setSelectedTreatment] = useState(group.results[0].treatment)
  const [selectedTrial, setSelectedTrial] = useState(group.results[0].id)
  const resultsForSelectedModel = group.results.filter(result => {
    return getModelValue(result) === selectedModel
  })
  const treatmentOptions = Array.from(new Set(resultsForSelectedModel.map(result => result.treatment))).toSorted(
    (firstTreatment, secondTreatment) => {
      return firstTreatment.localeCompare(secondTreatment)
    },
  )
  const activeTreatment = treatmentOptions.includes(selectedTreatment) ? selectedTreatment : treatmentOptions[0]
  const trials = resultsForSelectedModel.filter(result => {
    return result.treatment === activeTreatment
  })
  const selectedResult =
    trials.find(result => {
      return result.id === selectedTrial
    }) ??
    trials[0] ??
    group.results[0]

  const resultHeadingId = `result-${index}-heading`
  const summaryHeadingId = `result-${index}-summary-heading`

  return (
    <article
      aria-labelledby={resultHeadingId}
      className="flex flex-col gap-4"
      id={getScenarioAnchor(group.scenarioId, group.capability?.id).id}
    >
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          {showCapability && group.capability ? (
            <p className="text-body-small text-muted m-0">{group.capability.name}</p>
          ) : null}
          <h2 className="text-title-small m-0" id={resultHeadingId}>
            {group.scenarioId}
          </h2>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <FormControl>
            <FormControl.Label>Model</FormControl.Label>
            <Select
              value={selectedModel}
              onChange={event => {
                const nextModel = event.currentTarget.value
                const resultsForNextModel = group.results.filter(result => {
                  return getModelValue(result) === nextModel
                })
                const nextTreatment = resultsForNextModel.some(result => {
                  return result.treatment === selectedTreatment
                })
                  ? selectedTreatment
                  : (resultsForNextModel[0] ?? group.results[0]).treatment
                const nextTrial =
                  resultsForNextModel.find(result => {
                    return result.treatment === nextTreatment
                  }) ?? group.results[0]

                setSelectedModel(nextModel)
                setSelectedTreatment(nextTreatment)
                setSelectedTrial(nextTrial.id)
              }}
            >
              {sortedModelOptions.map(([value, label]) => {
                return (
                  <Select.Option key={value} value={value}>
                    {label}
                  </Select.Option>
                )
              })}
            </Select>
          </FormControl>
          <FormControl>
            <FormControl.Label>Treatment</FormControl.Label>
            <Select
              value={selectedTreatment}
              onChange={event => {
                const nextTreatment = event.currentTarget.value
                const nextTrial =
                  resultsForSelectedModel.find(result => {
                    return result.treatment === nextTreatment
                  }) ?? group.results[0]

                setSelectedTreatment(nextTreatment)
                setSelectedTrial(nextTrial.id)
              }}
            >
              {treatmentOptions.map(treatment => {
                return (
                  <Select.Option key={treatment} value={treatment}>
                    {treatment}
                  </Select.Option>
                )
              })}
            </Select>
          </FormControl>
          {trials.length > 1 ? (
            <FormControl>
              <FormControl.Label>Trial</FormControl.Label>
              <Select
                value={selectedResult.id}
                onChange={event => {
                  setSelectedTrial(event.currentTarget.value)
                }}
              >
                {trials.map((trial, trialIndex) => {
                  return (
                    <Select.Option key={trial.id} value={trial.id}>
                      Trial {trialIndex + 1} ({trial.id}){' - '}
                      {getRunnerLabel(trial)}
                    </Select.Option>
                  )
                })}
              </Select>
            </FormControl>
          ) : null}
        </div>
      </header>
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-3" aria-labelledby={summaryHeadingId}>
          <div className="flex flex-col gap-1">
            <div className="flex items-center flex-wrap gap-2">
              <h3 className="text-title-small m-0" id={summaryHeadingId}>
                Run summary
              </h3>
              <Label aria-label={`Runner: ${getRunnerLabel(selectedResult)}`}>{getRunnerLabel(selectedResult)}</Label>
            </div>
            <p className="text-body-medium text-muted m-0">
              Checks average per-check pass percentages or measurement means. Skipped outcomes and errors are excluded
              from values and shown separately. Usage includes implementation sessions only.
            </p>
          </div>
          <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3 m-0">
            <MetricCard title="Checks" value={selectedResult.checkSummary} footnote="Average across checks" />
            <MetricCard
              title="Turns"
              value={selectedResult.turns.toLocaleString('en-US')}
              unit="turns"
              footnote="Agent turns in the session"
            />
            <MetricCard
              title="Usage"
              value={selectedResult.outputTokens.toLocaleString('en-US')}
              unit="output tokens"
              footnote={`${selectedResult.premiumRequests.toLocaleString('en-US')} premium requests · ${
                selectedResult.aiCredits === null
                  ? 'N/A'
                  : selectedResult.aiCredits.toLocaleString('en-US', {maximumFractionDigits: 3})
              } AI credits`}
            />
            <MetricCard
              title="Time"
              value={formatDuration(selectedResult.sessionDurationMs)}
              unit="session"
              footnote={`${formatDuration(selectedResult.totalApiDurationMs)} API time`}
            />
          </dl>
        </section>
        <ResultTabs index={index} result={selectedResult} />
      </div>
    </article>
  )
}

type RunDetailsViewProps = {
  resource: {
    id: string
    name: string
    collectionLabel: string
    collectionHref: Route
    href: Route
  }
  breadcrumbs?: ReadonlyArray<{
    label: string
    href: Route
  }>
  run: PreparedRunDetails
}

type PreparedRunDetails = Omit<RunDetails, 'results'> & {results: Array<RunResult>}

export function RunResults({run}: {run: PreparedRunDetails}) {
  const resultGroups = groupResultsByScenario(run.results)
  const showCapability =
    new Set(
      resultGroups.map(group => {
        return group.capability?.id
      }),
    ).size > 1

  return (
    <div className="flex min-w-0 flex-col gap-16">
      {resultGroups.length === 0 ? <p>No trial results were recorded.</p> : null}
      {resultGroups.map((group, index) => {
        return (
          <ScenarioResults
            group={group}
            index={index}
            key={`${run.date}:${group.id}`}
            showCapability={showCapability}
          />
        )
      })}
    </div>
  )
}

export function countScenarioGroups(run: Pick<PreparedRunDetails, 'results'>) {
  return groupResultsByScenario(run.results).length
}

export function RunDetailsView({resource, breadcrumbs, run}: RunDetailsViewProps) {
  const trail = breadcrumbs ?? [
    {
      label: resource.collectionLabel,
      href: resource.collectionHref,
    },
    {
      label: resource.name,
      href: resource.href,
    },
  ]
  const [selectedCapabilityId, setSelectedCapabilityId] = useState('')
  const capabilities = new Map(
    run.results.flatMap(result => {
      return result.capability ? [[result.capability.id, result.capability] as const] : []
    }),
  )

  return (
    <PageLayout containerWidth="xlarge">
      <PageLayout.Content as="div">
        <div className="flex min-w-0 flex-col gap-6">
          <PageHeader>
            <PageHeader.ContextArea hidden={false}>
              <Breadcrumbs>
                {trail.map(item => {
                  return (
                    <Breadcrumbs.Item key={item.href} as={Link} href={item.href}>
                      {item.label}
                    </Breadcrumbs.Item>
                  )
                })}
              </Breadcrumbs>
            </PageHeader.ContextArea>
            <PageHeader.TitleArea>
              <PageHeader.Title as="h1">
                <time dateTime={run.date}>{run.date}</time>
              </PageHeader.Title>
            </PageHeader.TitleArea>
            <PageHeader.Description>Run results for {resource.name}.</PageHeader.Description>
          </PageHeader>
          {capabilities.size > 0 ? (
            <FormControl>
              <FormControl.Label>Capability</FormControl.Label>
              <Select
                value={selectedCapabilityId}
                onChange={event => {
                  setSelectedCapabilityId(event.currentTarget.value)
                }}
              >
                <Select.Option value="">All capabilities</Select.Option>
                {[...capabilities.values()].map(capability => {
                  return (
                    <Select.Option key={capability.id} value={capability.id}>
                      {capability.name}
                    </Select.Option>
                  )
                })}
              </Select>
            </FormControl>
          ) : null}
          <RunResults
            run={{
              ...run,
              results: run.results.filter(result => {
                return !selectedCapabilityId || result.capability?.id === selectedCapabilityId
              }),
            }}
          />
        </div>
      </PageLayout.Content>
    </PageLayout>
  )
}

export type {PreparedRunDetails, RunDetailsViewProps}
