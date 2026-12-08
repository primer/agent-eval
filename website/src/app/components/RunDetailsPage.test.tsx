import {renderToStaticMarkup} from 'react-dom/server'
import type {Route} from 'next'
import {afterEach, expect, test, vi} from 'vitest'
import {createBenchmarkRunDetails, createExperimentRunDetails} from '../../run-details'
import type {TranscriptEntry, WalkthroughUrls} from '../../run-details'
import {createBenchmarkOutput, createExperimentOutput, createTrial} from '../../test-fixtures'
import {RunDetailsPage} from './RunDetailsPage'
import {RunDetailsView, ToolCalls} from './RunDetailsView'
import {Transcript} from './Transcript'
import {UiWalkthrough} from './UiWalkthrough'
import {RunDetailsLoading} from './RunDetailsLoading'

vi.mock('server-only', () => {
  return {}
})
vi.mock('./RunDetailsView', async importOriginal => {
  const original = await importOriginal<typeof import('./RunDetailsView')>()
  return {...original, RunDetailsView: vi.fn(original.RunDetailsView)}
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

const resource = {
  id: 'noop',
  name: 'Noop',
  collectionLabel: 'Experiments',
  collectionHref: '/experiments' as const,
  href: '/experiments/noop' as Route,
}

test('renders tool arguments and output as escaped, expandable content in a Primer table and transcript', () => {
  const entries: Array<TranscriptEntry> = [
    {id: 'user', label: 'User', content: 'Run the command'},
    {
      id: 'call',
      label: 'Tool call: bash',
      content: '{"command":"<script>alert(1)</script>"}',
      toolCall: {
        name: 'bash',
        arguments: '{"command":"<script>alert(1)</script>"}',
        status: 'Failed',
        output: 'COMMAND_FAILED: <b>not HTML</b>',
      },
    },
    {id: 'result', label: 'Tool result: bash', content: 'Failed\n\nCOMMAND_FAILED: <b>not HTML</b>'},
  ]

  const table = renderToStaticMarkup(<ToolCalls entries={entries} />)
  const transcript = renderToStaticMarkup(<Transcript entries={entries} />)

  const headingId = table.match(/<h3[^>]*id="([^"]+)"[^>]*>Tool calls<\/h3>/)?.[1]
  expect(headingId).toBeDefined()
  expect(table).toContain(`aria-labelledby="${headingId}"`)
  expect(table).toContain('data-component="Table"')
  expect(table).toContain('View arguments')
  expect(table).toContain('View output')
  expect(table.match(/<details>/g)).toHaveLength(2)
  expect(table).not.toContain('Run the command')
  for (const html of [table, transcript]) {
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('COMMAND_FAILED: &lt;b&gt;not HTML&lt;/b&gt;')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<b>')
  }
})

test('distinguishes empty tool content from missing details', () => {
  const html = renderToStaticMarkup(
    <ToolCalls
      entries={[
        {
          id: 'empty',
          label: 'Tool call: bash',
          content: '',
          toolCall: {name: 'bash', arguments: '', output: '', status: 'Completed successfully'},
        },
        {id: 'missing', label: 'Tool call: view', content: 'Started', toolCall: {name: 'view', status: 'Started'}},
      ]}
    />,
  )

  expect(html.match(/>Empty</g)).toHaveLength(2)
  expect(html.match(/>Not recorded</g)).toHaveLength(2)
  expect(html).toContain('Started')
  expect(html).toContain('Completed successfully')
})

test.each(['Tool call: bash', 'Tool result: bash'])(
  'collapses %s transcript content by default while preserving its label and timestamp',
  label => {
    const timestamp = '2026-09-22T12:00:00.000Z'
    const html = renderToStaticMarkup(
      <Transcript entries={[{id: 'tool', label, timestamp, content: 'Tool content'}]} />,
    )

    expect(html).toMatch(/<details\b[^>]*>/)
    expect(html).toContain('data-component="Details"')
    expect(html).not.toMatch(/<details\b[^>]*\bopen(?:=|\s|>)/)
    const summary = html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1]
    expect(summary).toContain(label)
    expect(summary).toContain(timestamp)
    expect(summary).not.toContain('Tool content')
    expect(html).toMatch(/<\/summary>\s*<pre\b[^>]*>Tool content<\/pre>\s*<\/details>/)
  },
)

test('keeps conversation and session messages outside disclosures', () => {
  const html = renderToStaticMarkup(
    <Transcript
      entries={['User', 'Assistant', 'Session', 'Summary'].map(label => {
        return {id: label, label, content: `${label} content`}
      })}
    />,
  )

  expect(html).not.toContain('<details')
  expect(html.match(/<p\b/g)).toHaveLength(4)
  for (const label of ['User', 'Assistant', 'Session', 'Summary']) {
    expect(html).toContain(`${label} content`)
  }
})

test('presents reasoning in a Thinking disclosure expanded by default', () => {
  const content = '**Evaluating evidence**\n\nCompare `<main>` with the expected output.'
  const html = renderToStaticMarkup(<Transcript entries={[{id: 'reasoning', label: 'Reasoning', content}]} />)

  expect(html).toContain('Thinking')
  expect(html).toContain('octicon-comment')
  expect(html).toContain('<strong>Evaluating evidence</strong>')
  expect(html).toContain('Compare <code>&lt;main&gt;</code> with the expected output.')
  expect(html).toMatch(/<div\b[^>]*class="[^"]*\bitalic\b[^"]*"[^>]*data-size="small"/)
  expect(html).toMatch(/<details\b[^>]*\bopen=""/)
  const summary = html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1]
  expect(summary).toContain('Thinking')
  expect(summary).toContain('octicon-comment')
  expect(summary).toContain('octicon-chevron-right')
  expect(summary).not.toContain('Evaluating evidence')
})

test.each([
  {tool: 'glob', icon: 'file-directory'},
  {tool: 'rg', icon: 'search'},
  {tool: 'grep', icon: 'search'},
  {tool: 'view', icon: 'view-files'},
  {tool: 'bash', icon: 'terminal'},
  {tool: 'custom-tool', icon: 'terminal'},
])('uses the $icon icon for $tool calls and results', ({tool, icon}) => {
  const html = renderToStaticMarkup(
    <Transcript
      entries={[
        {id: 'call', label: `Tool call: ${tool}`, content: 'Arguments'},
        {id: 'result', label: `Tool result: ${tool}`, content: 'Output'},
      ]}
    />,
  )

  const summaries = [...html.matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>/g)]
  expect(summaries).toHaveLength(2)
  for (const [, summary] of summaries) {
    expect(summary).toContain(`octicon-${icon}`)
    expect(summary).toContain('octicon-chevron-right')
  }
})

test('shows when no tool call details were recorded', () => {
  const html = renderToStaticMarkup(<ToolCalls entries={[]} />)
  expect(html).toContain('data-component="Blankslate"')
  expect(html).toMatch(/<h3\b[^>]*>No tool call details<\/h3>/)
  expect(html).not.toContain('<table')
})

test('provides a selector for every repeated trial and result detail tab', async () => {
  const run = await createExperimentRunDetails(
    '2026-09-15',
    createExperimentOutput([createTrial(), createTrial({id: 'trial-2'})]),
  )
  const html = renderToStaticMarkup(<RunDetailsPage resource={resource} run={run} />)
  expect(html).toContain('Trial 1 (trial-1)')
  expect(html).toContain('Trial 2 (trial-2)')
  expect(html).toContain('result-0-checks-tab')
  expect(html).toContain('result-0-insights-tab')
  expect(html).toContain('result-0-code-tab')
  expect(html).not.toContain('Tests passed')
  expect(html).toMatch(/<h3\b[^>]*>No UI walkthrough<\/h3>/)
  expect(html).not.toContain('empty state renders')
})

test('labels the compact selectors and disables them without alternatives', async () => {
  const run = await createExperimentRunDetails('2026-09-15', createExperimentOutput([createTrial()]))
  const html = renderToStaticMarkup(<RunDetailsPage resource={resource} run={run} />)

  expect(html).toMatch(
    /<button(?=[^>]*aria-label="Model: gpt-5\.6-sol \(medium\)")(?=[^>]*aria-haspopup="dialog")(?=[^>]*data-size="small")(?=[^>]*disabled="")[^>]*>/,
  )
  expect(html).toMatch(
    /<button(?=[^>]*aria-label="Treatment: Control")(?=[^>]*aria-haspopup="dialog")(?=[^>]*data-size="small")(?=[^>]*disabled="")[^>]*>/,
  )
  expect(html).toMatch(/<button(?=[^>]*aria-label="Runner: Copilot CLI")(?=[^>]*disabled="")[^>]*>/)
  const text = html.replace(/<[^>]*>/g, '')
  expect(text).toContain('Model: gpt-5.6-sol (medium)')
  expect(text).toContain('Treatment: Control')
  expect(text).toContain('Runner: Copilot CLI')
})

test('renders an empty state for a current run without trials', () => {
  const html = renderToStaticMarkup(
    <RunDetailsPage
      resource={resource}
      run={{
        date: '2026-09-15',
        results: [],
      }}
    />,
  )

  expect(html).toContain('No trial results were recorded.')
})

test('titles the run page with its date beneath breadcrumbs to the collection and resource', () => {
  const html = renderToStaticMarkup(
    <RunDetailsPage
      resource={resource}
      run={{
        date: '2026-09-15',
        results: [],
      }}
    />,
  )

  expect(html).toMatch(/<h1\b[^>]*><time dateTime="2026-09-15">2026-09-15<\/time><\/h1>/)
  expect(html).toMatch(/<a\b[^>]*href="\/experiments"[^>]*>Experiments<\/a>/)
  expect(html).toMatch(/<a\b[^>]*href="\/experiments\/noop"[^>]*>Noop<\/a>/)
})

test.each([
  {runner: 'copilot-cli', label: 'Copilot CLI'},
  {runner: 'copilot-sdk', label: 'Copilot SDK'},
] as const)('labels the selected trial runner as $label ($runner)', async ({runner, label}) => {
  const run = await createExperimentRunDetails('2026-09-15', createExperimentOutput([createTrial({runner})]))
  const html = renderToStaticMarkup(<RunDetailsPage resource={resource} run={run} />)
  expect(html).toContain(`aria-label="Runner: ${label}"`)
  expect(html.replace(/<[^>]*>/g, '')).toContain(`Runner: ${label}`)
  expect(html).toContain('result-0-code-tab')
})

test.each([
  {
    name: 'the same model and treatment',
    overrides: {},
    disabled: false,
  },
  {
    name: 'a different treatment',
    overrides: {treatmentId: 'benchmark'},
    disabled: true,
  },
  {
    name: 'a different model',
    overrides: {
      model: {
        name: 'gpt-5.6-luna' as const,
        reasoningEffort: 'medium' as const,
      },
    },
    disabled: true,
  },
])('scopes runner choices when another runner uses $name', async ({overrides, disabled}) => {
  const run = await createExperimentRunDetails(
    '2026-09-15',
    createExperimentOutput([
      createTrial({runner: 'copilot-cli'}),
      createTrial({id: 'trial-2', runner: 'copilot-sdk', ...overrides}),
    ]),
  )
  const html = renderToStaticMarkup(<RunDetailsPage resource={resource} run={run} />)
  const runnerTrigger = html.match(/<button\b[^>]*aria-label="Runner: Copilot CLI"[^>]*>/)?.[0]

  expect(runnerTrigger).toBeDefined()
  expect(runnerTrigger?.includes('disabled=""')).toBe(disabled)
  expect(html).not.toContain('Trial 2 (trial-2) - Copilot SDK')
})

test.each(['benchmarks', 'experiments'] as const)(
  'passes lightweight %s preview references instead of file contents or tokens',
  async collection => {
    vi.stubEnv('PAGES_BASE_PATH', '/agent-eval')
    const content = 'const generatedSource = "not part of the run payload"\n'.repeat(1000)
    const run = await createExperimentRunDetails(
      '2026-09-03',
      createExperimentOutput([createTrial({id: 'trial 1', runner: 'copilot-sdk'})]),
      collection,
    )
    run.results[0].workspace = {
      type: 'available',
      truncated: false,
      entries: [
        {
          type: 'directory',
          name: 'src',
          path: 'src',
          children: [
            {
              type: 'file',
              name: 'index.ts',
              path: 'src/index.ts',
              size: content.length,
              preview: {type: 'text', content},
            },
          ],
        },
      ],
    }
    renderToStaticMarkup(
      <RunDetailsPage resource={{...resource, id: 'test-id', collectionHref: `/${collection}`}} run={run} />,
    )
    const props = vi.mocked(RunDetailsView).mock.calls[0][0]
    expect(props.run.results[0].runner).toBe('copilot-sdk')
    const payload = JSON.stringify(props.run)
    expect(payload).not.toContain('generatedSource')
    expect(payload).not.toContain('--shiki-')
    expect(payload).toContain(`/agent-eval/file-previews/${collection}/test-id/2026-09-03/trial%201/`)
    expect(payload).toContain('/preview.json')
    expect(payload).toContain(`/agent-eval/run-data/${collection}/`)
    expect(Buffer.byteLength(payload)).toBeLessThan(2000)
  },
)

test('keeps a shared scenario separate per capability and exposes capability filtering', async () => {
  const run = await createBenchmarkRunDetails({
    id: '2026-09-15',
    name: '2026-09-15',
    date: new Date('2026-09-15'),
    directory: '/results',
    output: createBenchmarkOutput([
      {...createTrial(), capabilityId: 'a'},
      {...createTrial({id: 'trial-2'}), capabilityId: 'b'},
    ]),
  })
  const html = renderToStaticMarkup(<RunDetailsPage resource={resource} run={run} />)
  const headings = [...html.matchAll(/<h2[^>]+id="result-\d+-heading"[^>]*>([^<]+)<\/h2>/g)].map(match => {
    return match[1]
  })
  expect(headings).toEqual(['empty-state', 'empty-state'])
  expect(html).toContain('<p class="text-body-small text-muted m-0">First capability</p>')
  expect(html).toContain('<p class="text-body-small text-muted m-0">Overlapping capability</p>')
  expect(html).toContain('All capabilities')
  expect(html).toContain('value="a"')
  expect(html).toContain('value="b"')
  const scenarioIds = [...html.matchAll(/<article[^>]+id="([^"]+)"/g)].map(match => {
    return match[1]
  })
  expect(scenarioIds).toHaveLength(2)
  expect(new Set(scenarioIds).size).toBe(2)
})

test.each([true, false])('reserves image placeholders before determining viewport loading when eager is %s', eager => {
  const html = renderToStaticMarkup(
    <UiWalkthrough
      scenarioId="example"
      eager={eager}
      walkthrough={{type: 'Screenshots', screenshots: ['/media/first.png', '/media/second.png']}}
    />,
  )
  const images = html.match(/<img[^>]+>/g) ?? []
  expect(images).toHaveLength(eager ? 1 : 0)
  if (eager) {
    expect(images[0]).toContain('loading="eager"')
  }
  expect(html).not.toContain('data:image')
  expect(html).not.toContain('/media/second.png')
  expect(html.match(/data-component="Spinner"/g)).toHaveLength(1)
  expect(html.match(/role="status"/g)).toHaveLength(2)
  expect(html.match(/aspect-\[8\/5\]/g)).toHaveLength(1)
})

test('renders one full-width carousel slide with labeled navigation and a live image count', () => {
  const html = renderToStaticMarkup(
    <UiWalkthrough
      scenarioId="example"
      eager
      walkthrough={{type: 'Screenshots', screenshots: ['/media/first.png', '/media/second.png']}}
    />,
  )
  expect(html).toContain('aria-roledescription="carousel"')
  expect(html).toContain('aria-label="UI walkthrough for example"')
  expect(html).toContain('aria-roledescription="slide"')
  expect(html).toContain('aria-label="1 of 2"')
  expect(html).toContain('aria-live="polite"')
  expect(html).toContain('Image 1 of 2')
  expect(html).toContain('alt="UI walkthrough step 1 for example"')
  expect(html).not.toContain('grid-cols')
  const previous = html.match(/<button[^>]*aria-label="Previous image"[^>]*>/)?.[0]
  const next = html.match(/<button[^>]*aria-label="Next image"[^>]*>/)?.[0]
  expect(previous).toContain('disabled=""')
  expect(next).toBeDefined()
  expect(next).not.toContain('disabled=""')
})

test.each([
  {type: 'Screenshot', screenshot: '/media/only.png'},
  {type: 'Screenshots', screenshots: ['/media/only.png']},
] satisfies Array<WalkthroughUrls>)('omits carousel controls for a single image ($type)', walkthrough => {
  const html = renderToStaticMarkup(<UiWalkthrough scenarioId="example" eager walkthrough={walkthrough} />)
  expect(html.match(/<img[^>]+>/g)).toHaveLength(1)
  expect(html).toContain('src="/media/only.png"')
  expect(html).not.toContain('Previous image')
  expect(html).not.toContain('Next image')
})

test('renders an empty state for an empty screenshots collection', () => {
  const html = renderToStaticMarkup(
    <UiWalkthrough scenarioId="example" eager walkthrough={{type: 'Screenshots', screenshots: []}} />,
  )
  expect(html).toContain('No UI walkthrough')
  expect(html).toContain('No UI walkthrough was recorded for this scenario.')
  expect(html).not.toContain('<img')
  expect(html).not.toContain('<button')
})

test('does not preload the bytes of an external walkthrough video', () => {
  const html = renderToStaticMarkup(
    <UiWalkthrough scenarioId="example" eager walkthrough={{type: 'Video', video: '/media/video.webm'}} />,
  )
  expect(html).toContain('preload="none"')
  expect(html).toContain('src="/media/video.webm"')
  expect(html).toContain('aspect-[8/5]')
  expect(html).not.toContain('data-component="Spinner"')
})

test('reserves one full-width browser frame while walkthrough details load', async () => {
  const run = await createExperimentRunDetails(
    '2026-09-15',
    createExperimentOutput([createTrial({walkthrough: {type: 'Screenshots', screenshots: ['one.png', 'two.png']}})]),
  )
  const html = renderToStaticMarkup(<RunDetailsPage resource={resource} run={run} />)
  expect(html).not.toContain('grid-cols-1 sm:grid-cols-2')
  expect(html.match(/data-component="Spinner"/g)).toHaveLength(1)
  expect(html.match(/aspect-\[8\/5\]/g)).toHaveLength(1)
  expect(html).toContain('Loading walkthrough image 1')
  expect(html).not.toContain('<img')
})

test.each(['checks', 'judges', 'transcript', 'insights'] as const)(
  'uses Primer skeletons with screen reader loading text for %s',
  async tab => {
    const run = await createExperimentRunDetails('2026-09-15', createExperimentOutput())
    const html = renderToStaticMarkup(<RunDetailsLoading tab={tab} result={run.results[0]} />)
    expect(html).toContain('role="status"')
    expect(html).toContain(`<span class="sr-only">Loading ${tab}...</span>`)
    expect(html).not.toContain('data-component="Spinner"')
    expect(html).toContain('data-component="SkeletonBox"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('min-h-64')
  },
)
