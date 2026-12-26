import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { fakeBrowser } from '~test/support/fake-navigation'
import { rowsOf } from '~test/support/table-rows'

import type { KybApplicationSummary } from './kyb-query'
import { KybQueue } from './KybQueue'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const idOf = (n: number) =>
  `b15e5500-0000-4000-8000-${String(n).padStart(12, '0')}`

const business = (
  n: number,
  patch: Partial<KybApplicationSummary> = {}
): KybApplicationSummary => ({
  id: idOf(n),
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  applicant: { name: 'Robin Vale', email: 'robin@example.test' },
  legalName: `Lantern Works ${n}`,
  country: 'PT',
  state: 'in_review',
  version: 4,
  createdAt: '2026-03-01T08:00:00.000Z',
  updatedAt: '2026-03-02T09:00:00.000Z',
  ...patch,
})

let pages: Record<
  string,
  { applications: KybApplicationSummary[]; nextCursor: string | null }
>
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

/** What the screen asked for: the state, the id and the cursor. */
const asked = () =>
  fetchMock.mock.calls.map(([input]) => {
    const { searchParams } = new URL((input as Request).url)
    return ['state', 'id', 'cursor']
      .map((key) => searchParams.get(key) ?? '')
      .join(':')
  })

beforeEach(() => {
  vi.useFakeTimers({
    now: new Date('2026-03-02T12:30:00.000Z'),
    toFake: ['Date'],
  })
  fakeBrowser.reset('/ops/kyb')
  pages = {
    'in_review::': {
      applications: [
        business(1),
        business(2, {
          applicant: { name: null, email: 'robin@example.test' },
          legalName: null,
          country: null,
        }),
      ],
      nextCursor: 'page-2',
    },
    'in_review::page-2': { applications: [business(3)], nextCursor: null },
    'all::': {
      applications: [business(4, { state: 'needs_info' })],
      nextCursor: null,
    },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => {
    const page = pages[asked().at(-1)!]
    return new Response(
      JSON.stringify(page ?? { applications: [], nextCursor: null }),
      { headers: { 'content-type': 'application/json' } }
    )
  })
})
afterEach(() => {
  fakeBrowser.restore()
  vi.useRealTimers()
})

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <KybQueue />
    </QueryClientProvider>
  )

describe('KybQueue', () => {
  it('has the businesses that wait, each with who applied, from where and for how long', async () => {
    show()
    const table = await screen.findByRole('table', {
      name: 'Businesses waiting for a reviewer, the one that has waited longest first',
    })
    expect(rowsOf(table)).toEqual([
      ['Business', 'Applicant', 'Country', 'Waiting'],
      ['Lantern Works 1', 'Robin Vale', 'Portugal', '3 hours'],
      ['No name on file', 'robin@example.test', '', '3 hours'],
    ])
    expect(
      within(table).getByRole('link', { name: 'Lantern Works 1' })
    ).toHaveAttribute('href', `/ops/kyb/${idOf(1)}`)
    expect(asked()).toEqual(['in_review::'])
  })

  it('has every state behind the filter, and says of each which it is', async () => {
    show()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'All' }))
    expect(await screen.findByText('Lantern Works 4')).toBeVisible()
    expect(fakeBrowser.search).toBe('state=all')
    const [headings, row] = rowsOf(screen.getByRole('table'))
    expect(headings.slice(3)).toEqual(['State', 'Applied'])
    expect(row[3]).toBe('Change asked for')
  })

  it('keeps the page before on screen while the next one loads', async () => {
    show()
    await screen.findByText('Lantern Works 1')
    let arrive: (response: Response) => void = () => {}
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        arrive = resolve
      })
    )
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(asked().at(-1)).toBe('in_review::page-2'))
    expect(screen.getByText('Lantern Works 1')).toBeVisible()

    arrive(
      new Response(JSON.stringify(pages['in_review::page-2']), {
        headers: { 'content-type': 'application/json' },
      })
    )
    expect(await screen.findByText('Lantern Works 3')).toBeVisible()
    expect(screen.queryByText('Lantern Works 1')).toBeNull()
  })

  it('offers to look in every state when an id is not in the queue', async () => {
    pages[`all:${idOf(9)}:`] = {
      applications: [business(9, { state: 'approved' })],
      nextCursor: null,
    }
    fakeBrowser.reset('/ops/kyb', `id=${idOf(9)}`)
    show()
    expect(
      await screen.findByText('No application has this id here')
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Look in all' }))
    expect(await screen.findByText('Lantern Works 9')).toBeVisible()
  })

  it('says so when nothing waits, and leads back from a state with none', async () => {
    pages = {}
    const { unmount } = show()
    expect(
      await screen.findByText('Nothing waits for a reviewer')
    ).toBeVisible()
    unmount()

    fakeBrowser.reset('/ops/kyb', 'state=expired')
    show()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Back to the queue' })
    )
    expect(fakeBrowser.search).toBe('')
  })
})
