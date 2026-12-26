import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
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

import { ConversionsList } from './ConversionsList'
import type { OpsConversionSummary } from './conversions-query'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const CUSTOMER = 'c0ffee00-0000-4000-8000-000000000001'

const summary = (
  n: number,
  stuck: OpsConversionSummary['stuck']
): OpsConversionSummary => ({
  id: `7a9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`,
  customerId: CUSTOMER,
  customerName: 'Jordan Lee',
  direction: n % 2 === 0 ? 'burn' : 'mint',
  usdAmount: `${n}00.00`,
  acusdAmount: `${n}00.000000`,
  state: 'submitted',
  reasonCode: null,
  attempt: 12,
  nextAttemptAt: '2026-03-03T09:00:00.000Z',
  pollingSince: '2026-03-02T09:00:00.000Z',
  pollingEndsAt: '2026-03-03T09:00:00.000Z',
  stuck,
  createdAt: '2026-03-02T09:00:00.000Z',
  updatedAt: '2026-03-02T09:00:00.000Z',
  version: 14,
})

let pages: Record<
  string,
  { conversions: OpsConversionSummary[]; nextCursor: string | null }
>

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const asked = () =>
  fetchMock.mock.calls.map(([input]) => new URL((input as Request).url).search)

beforeEach(() => {
  fakeBrowser.reset('/ops/conversions')
  pages = {
    '?view=stuck': {
      conversions: [summary(1, 'polling_ended'), summary(2, 'held_back')],
      nextCursor: null,
    },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const page = pages[new URL((input as Request).url).search]
    return new Response(
      JSON.stringify(page ?? { conversions: [], nextCursor: null }),
      { headers: { 'content-type': 'application/json' } }
    )
  })
})

afterEach(() => fakeBrowser.restore())

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ConversionsList />
    </QueryClientProvider>
  )
}

describe('ConversionsList', () => {
  it('opens on the stuck conversions, each with why and a link to it', async () => {
    renderList()
    const first = await screen.findByRole('link', { name: '$100.00' })
    expect(first).toHaveAttribute(
      'href',
      `/ops/conversions/${summary(1, null).id}`
    )
    const [headings, ...conversions] = rowsOf(screen.getByRole('table'))
    expect(headings).toEqual([
      'Amount',
      'Direction',
      'Customer',
      'State',
      'Why',
      'Requested',
    ])
    expect(conversions.map((row) => row.slice(0, 5))).toEqual([
      [
        '$100.00',
        'Dollars to ACUSD',
        'Jordan Lee',
        'At the issuerPast its time',
        'Past its time',
      ],
      [
        '$200.00',
        'ACUSD to dollars',
        'Jordan Lee',
        'At the issuerBehind a dead event',
        'Behind a dead event',
      ],
    ])
  })

  it('leads from a customer to all of their conversions', async () => {
    renderList()
    const [customer] = await screen.findAllByRole('link', {
      name: 'Jordan Lee',
    })
    expect(customer).toHaveAttribute(
      'href',
      `/ops/conversions?view=all&id=${CUSTOMER}`
    )
  })

  it('sends the filters of the URL, and writes a new one to it', async () => {
    fakeBrowser.reset(
      '/ops/conversions',
      `view=all&direction=burn&id=${CUSTOMER}`
    )
    renderList()
    expect(await screen.findByText('No conversions match')).toBeVisible()
    expect(asked()).toEqual([`?view=all&direction=burn&search=${CUSTOMER}`])

    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Failed' }))
    expect(fakeBrowser.search).toBe(
      `view=all&direction=burn&id=${CUSTOMER}&state=failed`
    )
  })

  it('says nothing is stuck, and that nothing matches once filtered', async () => {
    pages['?view=stuck'] = { conversions: [], nextCursor: null }
    renderList()
    expect(await screen.findByText('Nothing is stuck')).toBeVisible()

    fakeBrowser.reset('/ops/conversions', 'direction=mint')
    expect(await screen.findByText('No conversions match')).toBeVisible()
  })

  it('shows a load that failed, with a way to try again', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Unprocessable Content',
            status: 422,
            code: 'VALIDATION_FAILED',
            detail: 'The request is not valid.',
          }),
          {
            status: 422,
            headers: { 'content-type': 'application/problem+json' },
          }
        )
    )
    fakeBrowser.reset('/ops/conversions', 'cursor=old-link')
    renderList()
    expect(
      await screen.findByText('The conversions did not load')
    ).toBeVisible()
    // An old cursor fails, and the first page is one press away
    expect(screen.getByRole('button', { name: /First page/ })).toBeVisible()
  })
})
