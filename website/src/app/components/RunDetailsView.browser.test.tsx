import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, expect, test, vi} from 'vitest'
import {RunResults, type PreparedRunDetails} from './RunDetailsView'

vi.mock('../../run-data-client', () => {
  return {
    loadTrialDetails: async () => ({
      checks: [],
      walkthrough: {type: 'Unavailable'},
      judges: [],
    }),
    loadTrialTranscript: async () => [],
  }
})

vi.mock('next/link', () => {
  return {default: 'a'}
})

vi.mock('next/image', () => {
  return {default: 'img'}
})

function createResult({
  id,
  runner,
  treatment,
  model = 'gpt-5.6-sol',
  outputTokens,
}: {
  id: string
  runner: 'copilot-cli' | 'copilot-sdk'
  treatment: string
  model?: string
  outputTokens: number
}): PreparedRunDetails['results'][number] {
  return {
    id,
    scenarioId: 'example-scenario',
    treatment,
    model,
    reasoningEffort: 'medium',
    runner,
    checkSummary: '100%',
    turns: 2,
    outputTokens,
    premiumRequests: 1,
    aiCredits: 0.1,
    totalApiDurationMs: 2000,
    sessionDurationMs: 3000,
    tools: [],
    counts: {checks: 0, transcript: 0, judges: 0},
    walkthroughPreview: {type: 'Unavailable', count: 0},
    detailsUrl: `${id}/details.json`,
    transcriptUrl: `${id}/transcript.json`,
    workspace: {
      type: 'available',
      truncated: false,
      entries: [
        {
          type: 'file',
          name: `${id}.txt`,
          path: `${id}.txt`,
          size: 0,
          preview: {type: 'unavailable', reason: 'File preview is not recorded.'},
        },
      ],
    },
  }
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = container.querySelector(`button[aria-label="${label}"]`)
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Could not find button "${label}"`)
  }
  return button
}

async function selectOption(container: HTMLElement, label: string, value: string): Promise<void> {
  await act(async () => {
    findButton(container, label).click()
  })

  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => {
    return item.textContent?.trim() === value
  })
  if (!option) {
    throw new Error(`Could not find option "${value}"`)
  }

  await act(async () => {
    option.click()
  })
}

function getTrialSelect(container: HTMLElement): HTMLSelectElement {
  const select = container.querySelector('select')
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error('Could not find the repeated-trial selector')
  }
  return select
}

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

test('switches runners, updates trial details, retains available runners, and falls back when unavailable', async () => {
  const run: PreparedRunDetails = {
    date: '2026-12-08',
    results: [
      createResult({id: 'control-cli-1', runner: 'copilot-cli', treatment: 'Control', outputTokens: 101}),
      createResult({id: 'control-cli-2', runner: 'copilot-cli', treatment: 'Control', outputTokens: 102}),
      createResult({id: 'control-sdk-1', runner: 'copilot-sdk', treatment: 'Control', outputTokens: 201}),
      createResult({id: 'control-sdk-2', runner: 'copilot-sdk', treatment: 'Control', outputTokens: 202}),
      createResult({id: 'benchmark-cli', runner: 'copilot-cli', treatment: 'Benchmark', outputTokens: 301}),
      createResult({id: 'benchmark-sdk', runner: 'copilot-sdk', treatment: 'Benchmark', outputTokens: 302}),
      createResult({
        id: 'other-model-sdk',
        runner: 'copilot-sdk',
        treatment: 'Benchmark',
        model: 'gpt-5.6-luna',
        outputTokens: 401,
      }),
      createResult({
        id: 'other-treatment-cli',
        runner: 'copilot-cli',
        treatment: 'Control',
        model: 'gpt-5.6-luna',
        outputTokens: 402,
      }),
      createResult({
        id: 'fallback-cli',
        runner: 'copilot-cli',
        treatment: 'Benchmark',
        model: 'gpt-5.6-neon',
        outputTokens: 501,
      }),
    ],
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  cleanup = async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  }

  await act(async () => {
    root.render(createElement(RunResults, {run}))
  })

  await selectOption(container, 'Runner: Copilot CLI', 'Copilot SDK')
  expect(container.textContent).toMatch(/201\s*output tokens/)
  expect([...getTrialSelect(container).options].map(option => option.value)).toEqual(['control-sdk-1', 'control-sdk-2'])

  const codeTab = container.querySelector('#result-0-code-tab')
  if (!(codeTab instanceof HTMLElement)) {
    throw new Error('Could not find the Code tab')
  }
  await act(async () => {
    codeTab.click()
  })
  expect(container.textContent).toContain('control-sdk-1.txt')

  await act(async () => {
    const trialSelect = getTrialSelect(container)
    trialSelect.value = 'control-sdk-2'
    trialSelect.dispatchEvent(new Event('change', {bubbles: true}))
  })
  expect(container.textContent).toMatch(/202\s*output tokens/)
  expect(container.textContent).toContain('control-sdk-2.txt')

  await selectOption(container, 'Treatment: Control', 'Benchmark')
  expect(findButton(container, 'Runner: Copilot SDK').disabled).toBe(false)
  expect(container.textContent).toMatch(/302\s*output tokens/)
  expect(container.textContent).toContain('benchmark-sdk.txt')

  await selectOption(container, 'Model: gpt-5.6-sol (medium)', 'gpt-5.6-luna (medium)')
  expect(findButton(container, 'Runner: Copilot SDK').disabled).toBe(true)
  expect(container.textContent).toMatch(/401\s*output tokens/)
  expect(container.textContent).toContain('other-model-sdk.txt')

  await selectOption(container, 'Treatment: Benchmark', 'Control')
  expect(findButton(container, 'Runner: Copilot CLI').disabled).toBe(true)
  expect(container.textContent).toMatch(/402\s*output tokens/)
  expect(container.textContent).toContain('other-treatment-cli.txt')

  await selectOption(container, 'Treatment: Control', 'Benchmark')
  expect(findButton(container, 'Runner: Copilot SDK').disabled).toBe(true)
  expect(container.textContent).toMatch(/401\s*output tokens/)

  await selectOption(container, 'Model: gpt-5.6-luna (medium)', 'gpt-5.6-neon (medium)')
  expect(findButton(container, 'Runner: Copilot CLI').disabled).toBe(true)
  expect(container.textContent).toMatch(/501\s*output tokens/)
  expect(container.textContent).toContain('fallback-cli.txt')
})
