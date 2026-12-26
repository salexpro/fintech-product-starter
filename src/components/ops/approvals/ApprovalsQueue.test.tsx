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

import type { ApprovalSummary } from './approvals-query'
import { ApprovalsQueue } from './ApprovalsQueue'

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

const CUSTOMER = 'c0ffee00-0000-4000-8000-000000000001'
const id = (n: number) =>
  `a990a100-0000-4000-8000-${String(n).padStart(12, '0')}`

const release: ApprovalSummary = {
  id: id(1),
  state: 'pending',
  action: 'hold.release',
  title: 'Release a hold',
  asset: 'ACUSD',
  amount: '12500.000000',
  customerId: CUSTOMER,
  aboutName: 'Jordan Lee',
  requestedBy: { id: 'user_morgan', name: 'Morgan Diaz' },
  requestedAt: '2026-03-02T09:00:00.000Z',
  expiresAt: '2026-03-03T09:00:00.000Z',
  closedAt: null,
  version: 1,
}
/** Roles move no money, and are about somebody who may be no customer. */
const role: ApprovalSummary = {
  ...release,
  id: id(2),
  action: 'role.grant',
  title: 'Give the role support',
  asset: null,
  amount: null,
  customerId: null,
  aboutName: 'Avery Kim',
  requestedBy: { id: 'user_gone', name: null },
}

const answers = {
  '?state=pending': [release, role],
  '?state=closed': [
    {
      ...release,
      id: id(3),
      state: 'lapsed' as const,
      closedAt: null,
      expiresAt: '2025-12-30T12:00:00.000Z',
    },
  ],
}
let waiting: ApprovalSummary[]
let nextCursor: string | null

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  vi.useFakeTimers({
    now: new Date('2026-03-02T12:30:00.000Z'),
    toFake: ['Date'],
  })
  fakeBrowser.reset('/ops/approvals')
  waiting = answers['?state=pending']
  nextCursor = null
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const { search } = new URL((input as Request).url)
    return new Response(
      JSON.stringify({
        approvals:
          search === '?state=closed' ? answers['?state=closed'] : waiting,
        nextCursor,
      }),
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
      <ApprovalsQueue />
    </QueryClientProvider>
  )

describe('ApprovalsQueue', () => {
  it('says what each asks for, how much, about whom, by whom and since when', async () => {
    show()
    const table = await screen.findByRole('table', {
      name: 'Requests that wait for a second person, the oldest first',
    })
    const [headings, hold, grant] = rowsOf(table)
    expect(headings).toEqual([
      'Asked for',
      'Amount',
      'About',
      'Asked by',
      'Waiting',
      'Waits until',
    ])
    expect(hold.slice(0, 5)).toEqual([
      'Release a hold',
      '12,500.00 ACUSD',
      'Jordan Lee',
      'Morgan Diaz',
      '3 hours',
    ])
    expect(grant.slice(0, 5)).toEqual([
      'Give the role support',
      '',
      'Avery Kim',
      // A person the sign-in provider does not know any more
      'user_gone',
      '3 hours',
    ])
  })

  it('leads to the request, and from its customer to their transfers', async () => {
    show()
    const table = within(await screen.findByRole('table'))
    expect(table.getByRole('link', { name: 'Release a hold' })).toHaveAttribute(
      'href',
      `/ops/approvals/${id(1)}`
    )
    expect(table.getByRole('link', { name: 'Jordan Lee' })).toHaveAttribute(
      'href',
      `/ops/transfers?view=all&customer=${CUSTOMER}`
    )
    // A user whose roles would change has no records to lead to
    expect(table.queryByRole('link', { name: 'Avery Kim' })).toBeNull()
  })

  it('has the ones that ended behind the filter, each with how it ended', async () => {
    show()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Ended' }))
    expect(fakeBrowser.search).toBe('state=closed')

    const [headings, lapsed] = rowsOf(
      await screen.findByRole('table', {
        name: 'Requests that ended, the newest first',
      })
    )
    expect(headings.slice(4)).toEqual(['State', 'Ended'])
    // Nobody closed it: it ended when its time was over
    expect(lapsed.slice(4)).toEqual(['Lapsed', 'Dec 30, 2025'])
  })

  it('keeps its rows while the next page loads, and not under the headings of another state', async () => {
    nextCursor = 'page-2'
    show()
    await screen.findByRole('table')
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('table')).toHaveTextContent('Release a hold')

    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Ended' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    // It has not ended, so it is not shown as if it had
    expect(screen.queryByText('Release a hold')).toBeNull()
  })

  it('says so when nothing waits', async () => {
    waiting = []
    show()
    expect(await screen.findByText('Nothing is waiting')).toBeVisible()
  })
})
