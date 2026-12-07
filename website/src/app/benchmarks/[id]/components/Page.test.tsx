import {renderToStaticMarkup} from 'react-dom/server'
import {expect, test} from 'vitest'
import type {BenchmarkComparison, BenchmarkPageResults} from '../../../../benchmark-results'
import type {Benchmark} from '../../../../benchmarks'
import type {PreparedRunDetails} from '../../../components/RunDetailsView'
import {Page} from './Page'
import {RunPage} from '../../../runs/components/RunPage'

const comparison: BenchmarkComparison = {
  checks: '80% (+10%)',
  outputTokens: '100',
  premiumRequests: '1',
  aiCredits: '2',
  sessionTime: '30s',
  apiTime: '20s',
}

const benchmark: Benchmark = {
  id: 'design-system',
  name: 'Design System',
  description: 'Compare agent performance.',
  models: [],
  capabilities: [
    {
      id: 'components',
      name: 'Components',
      scenarios: [{id: 'button'}],
    },
    {
      id: 'icons',
      name: 'Icons',
      scenarios: [{id: 'octicon'}],
    },
  ],
}

const results: BenchmarkPageResults = {
  date: '2026-10-19',
  comparison,
  scenarios: [],
  capabilities: benchmark.capabilities.map(capability => {
    return {
      id: capability.id,
      name: capability.name,
      comparison,
      scenarios: capability.scenarios.map(scenario => {
        return {
          id: scenario.id,
          comparison,
          models: [
            {
              id: `${scenario.id}-model`,
              model: `${scenario.id}-model`,
              reasoningEffort: 'medium',
              comparison,
            },
          ],
        }
      }),
    }
  }),
}

test('benchmark overview links capabilities without expanding every scenario and model', () => {
  const html = renderToStaticMarkup(<Page benchmark={benchmark} results={results} runs={[]} />)

  expect(html).toContain('href="/benchmarks/design-system/capabilities/components"')
  expect(html).toContain('href="/benchmarks/design-system/capabilities/icons"')
  expect(html).toContain('Capability overview')
  expect(html).toContain(comparison.checks)
  expect(html).not.toContain('button-model')
  expect(html).not.toContain('octicon-model')
})

test('capability page shows only its scenario and model results', () => {
  const html = renderToStaticMarkup(
    <Page benchmark={benchmark} results={results} runs={[]} capabilityId="components" />,
  )

  expect(html.match(/<a\b[^>]*href="\/benchmarks\/design-system\/capabilities\/components"[^>]*>/)?.[0]).toContain(
    'aria-current="page"',
  )
  expect(html).toContain('href="/scenarios/button"')
  expect(html).toContain('button-model')
  expect(html).toContain('medium')
  expect(html).not.toContain('href="/scenarios/octicon"')
  expect(html).not.toContain('octicon-model')
})

test('historical capability summaries do not link to routes absent from the benchmark', () => {
  const html = renderToStaticMarkup(
    <Page
      benchmark={{
        ...benchmark,
        capabilities: [],
      }}
      results={results}
      runs={[]}
    />,
  )

  expect(html).toContain('Components')
  expect(html).toContain(comparison.checks)
  expect(html).not.toContain('href="/benchmarks/design-system/capabilities/components"')
})

test('runs view keeps dated run links separate from capability results', () => {
  const html = renderToStaticMarkup(
    <Page
      benchmark={benchmark}
      results={results}
      runs={[
        {
          id: 'latest',
          name: '2026-10-19',
          resultCount: 10,
          checks: '80%',
        },
      ]}
      tab="runs"
    />,
  )

  expect(html.match(/<a\b[^>]*href="\/benchmarks\/design-system\/runs"[^>]*>/)?.[0]).toContain('aria-current="page"')
  expect(html).toContain('href="/runs/benchmarks/design-system/2026-10-19"')
  expect(html).toContain('Benchmark runs')
  expect(html).not.toContain('Capability overview')
})

test.each([null, {...results, capabilities: []}])(
  'capabilities without results keep navigation and show an empty state (%#)',
  results => {
    const html = renderToStaticMarkup(
      <Page benchmark={benchmark} results={results} runs={[]} capabilityId="components" />,
    )

    expect(html).toContain('No results yet')
    expect(html).toContain('href="/benchmarks/design-system/capabilities/icons"')
    expect(html).not.toContain('button-model')
  },
)

test('run capability navigation keeps the current run tab and scopes the tabs to the capability', () => {
  const html = renderToStaticMarkup(
    <RunPage
      benchmark={benchmark}
      date="2026-10-19"
      runCount={1}
      capabilityId="icons"
      scenarioCount={1}
      content={{
        type: 'scenarios',
        run: {
          date: '2026-10-19',
          results: [],
        } as unknown as PreparedRunDetails,
      }}
    />,
  )
  const runHref = '/runs/benchmarks/design-system/2026-10-19'
  expect(html).toContain(`href="${runHref}/scenarios"`)
  expect(html).toContain(`href="${runHref}/capabilities/components/scenarios"`)
  const currentHrefs = [...html.matchAll(/<a[^>]*aria-current="page"[^>]*>/g)].map(match => {
    return match[0].match(/href="([^"]+)"/)?.[1]
  })
  expect(currentHrefs).toEqual([`${runHref}/capabilities/icons/scenarios`, `${runHref}/capabilities/icons/scenarios`])
  expect(html).toContain(`href="${runHref}/capabilities/icons"`)
  expect(html).toContain('>Icons</h1>')
})
