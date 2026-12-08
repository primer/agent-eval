import {renderToStaticMarkup} from 'react-dom/server'
import {expect, test} from 'vitest'
import {checks} from '../../test-fixtures'
import {CheckResults} from './CheckResults'

test('renders outcomes, measurements, group IDs, units, directions, skips, and errors', () => {
  const html = renderToStaticMarkup(<CheckResults checks={checks} />)
  for (const text of [
    'tests',
    'empty state renders',
    'Successful',
    'keyboard access',
    'Failed',
    'optional browser',
    'Skipped',
    'Check error',
    'Browser unavailable',
    'performance / render',
    'lower-is-better',
    '10 ms',
    '20 ms',
    'Timeout',
  ]) {
    expect(html).toContain(text)
  }
})

test('renders empty checks and empty value groups without inventing a score', () => {
  const empty = renderToStaticMarkup(<CheckResults checks={[]} />)
  expect(empty).toContain('data-component="Blankslate"')
  expect(empty).toMatch(/<h3\b[^>]*>No checks<\/h3>/)
  const emptyValues = renderToStaticMarkup(
    <CheckResults checks={[{check: {name: 'empty', files: []}, result: {type: 'outcomes', outcomes: []}}]} />,
  )
  expect(emptyValues).toMatch(/<h3\b[^>]*>No values recorded<\/h3>/)
  expect(emptyValues).toContain('No values were recorded for this check.')
})

test('summarizes outcomes and lists unsuccessful checks before successful ones', () => {
  const html = renderToStaticMarkup(<CheckResults checks={checks} />)
  expect(html).toContain('Some checks were not successful')
  expect(html).toContain('2 errored, 1 failing, 1 skipped, 1 successful checks, 2 measurements')
  const order = [
    'Browser unavailable',
    'keyboard access',
    'optional browser',
    '1 successful check<',
    'empty state renders',
  ]
  const positions = order.map(text => {
    return html.indexOf(text)
  })
  expect(positions.every(position => position >= 0)).toBe(true)
  expect([...positions].sort((a, b) => a - b)).toEqual(positions)
})

test('uses distinct decorative icons for each outcome status', () => {
  const html = renderToStaticMarkup(<CheckResults checks={checks} />)
  for (const [color, icon] of [
    ['text-success', 'octicon-check'],
    ['text-danger', 'octicon-x'],
    ['text-muted', 'octicon-skip'],
    ['text-danger', 'octicon-stop'],
  ]) {
    expect(html).toMatch(new RegExp(`${color} shrink-0[^"]*"><svg[^>]*aria-hidden="true"[^>]*class="octicon ${icon}"`))
  }
})

test('escapes arbitrary check errors and supplies labels for outcomes without IDs', () => {
  const html = renderToStaticMarkup(
    <CheckResults
      checks={[
        {
          check: {name: '<script>', files: []},
          result: {
            type: 'outcomes',
            outcomes: [
              {type: 'outcome', status: 'skipped', annotations: []},
              {type: 'error', message: '<script>alert(1)</script>', annotations: []},
            ],
          },
        },
      ]}
    />,
  )
  expect(html).toContain('Outcome 1')
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  expect(html).not.toContain('<script>')
})
