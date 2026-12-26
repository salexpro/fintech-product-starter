import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  configure,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { orderGateMessage } from '~domain/orders/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'

import { OrderDetail } from './OrderDetail'
import { opsOrderQueryOptions, type OpsOrder } from './orders-query'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

// The screen reads the cache unless a test lets a request through
const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const ORDER_ID = '0b9f8a52-4c11-4f7e-9d0a-2a7e5c1d3b64'
const NOW = new Date('2026-03-04T10:00:00.000Z')

const stuck: OpsOrder = {
  id: ORDER_ID,
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  customerName: 'Jordan Lee',
  symbol: 'NOVA',
  side: 'buy',
  type: 'limit',
  quantity: '2.500000',
  filledQuantity: '0.000000',
  limitPrice: '10.0000',
  worstPrice: '10.0000',
  quotePrice: '12.3400',
  lockedAmount: '25.00',
  filledAmount: '0.00',
  state: 'submitted',
  reasonCode: null,
  cancelRequested: false,
  attempt: 1900,
  nextAttemptAt: '2026-03-04T09:00:00.000Z',
  pollingEndsAt: '2026-03-04T09:00:00.000Z',
  stuck: 'polling_ended',
  expiresAt: '2026-03-03T09:00:00.000Z',
  createdAt: '2026-03-02T09:00:00.000Z',
  updatedAt: '2026-03-02T09:00:00.000Z',
  version: 1902,
  brokerReference: 'mock_ord_1',
  customer: {
    id: 'c0ffee00-0000-4000-8000-000000000001',
    userId: 'user_jordan',
    name: 'Jordan Lee',
    email: 'jordan.lee@example.org',
    status: 'active',
  },
  fills: [],
  timeline: [
    {
      id: '1',
      state: 'created',
      at: '2026-03-02T09:00:00.000Z',
      title: 'Placed',
      tone: 'done',
    },
    {
      id: '2',
      state: 'submitted',
      at: '2026-03-02T09:00:02.000Z',
      title: 'Taken by the broker',
      tone: 'current',
    },
  ],
  postings: [
    {
      id: 'j1',
      kind: 'trade.buy.locked',
      reference: ORDER_ID,
      postedAt: '2026-03-02T09:00:00.000Z',
      memo: null,
      reversesJournalId: null,
      entries: [
        {
          account: {
            code: 'cust:c0ffee00',
            name: 'Customer funds',
            kind: 'customer',
            customerId: 'c0ffee00',
          },
          bucket: { code: 'available', name: 'Available' },
          asset: 'USD',
          amount: '25.00',
          side: 'debit',
        },
      ],
    },
  ],
  auditTrail: { entries: [], truncated: false },
  events: [
    {
      eventId: '6f1c0000-0000-4000-8000-000000000001',
      type: 'order.poll',
      status: 'dead',
      attempts: 33,
      nextAttemptAt: '2026-03-02T11:00:00.000Z',
      createdAt: '2026-03-02T09:30:00.000Z',
      processedAt: null,
    },
  ],
  actions: { cancelAtBroker: { allowed: true } },
}

/** The same order, filled by the broker while the screen was open. */
const filledMeanwhile: OpsOrder = {
  ...stuck,
  state: 'filled',
  filledQuantity: '2.500000',
  filledAmount: '24.80',
  stuck: null,
  version: 1903,
  actions: {
    cancelAtBroker: {
      allowed: false,
      reason: 'ORDER_NOT_OPEN',
      message: 'This order filled. There is nothing left to cancel.',
    },
  },
}

const me = (roles: Role[], stepUpEnforced = true): Me => ({
  user: {
    id: 'user_morgan',
    name: 'Morgan Diaz',
    email: 'morgan.diaz@example.org',
    twoFactorEnabled: true,
  },
  roles,
  permissions: permissionsFor(roles),
  credentialKind: 'session',
  sessionExpiresAt: '2030-01-01T00:00:00.000Z',
  stepUpEnforced,
})

function renderDetail(order: OpsOrder, viewer: Me = me(['ops_admin'])) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)
  client.setQueryData(opsOrderQueryOptions(ORDER_ID).queryKey, order)
  return render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <OrderDetail orderId={ORDER_ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const problem = (status: number, code: string, detail: string) =>
  json({ type: 'about:blank', title: 'Conflict', status, code, detail }, status)

const cancelButton = () =>
  screen.getByRole('button', { name: /^Cancel at the broker/ })

/** The requests the screen sent, as method and path. */
const sent = () =>
  fetchMock.mock.calls.map(([input]) => {
    const request = input as Request
    return `${request.method} ${new URL(request.url).pathname}`
  })

async function cancelWith(note: string) {
  await userEvent.click(cancelButton())
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
  await userEvent.click(await screen.findByRole('option', { name: note }))
  await userEvent.click(
    within(dialog).getByRole('button', { name: 'Cancel at the broker' })
  )
}

describe('OrderDetail: the order', () => {
  it('shows the order, why it is stuck, the customer, the journals and the events', () => {
    renderDetail(stuck)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Buy 2.5 NOVA'
    )
    expect(screen.getByText('At the broker')).toBeVisible()
    expect(screen.getByText('Past its time')).toBeVisible()
    expect(
      screen.getByText(
        'The sweeper stopped asking the broker about this order. It waits for a person.'
      )
    ).toBeVisible()
    expect(screen.getByText('Jordan Lee')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Their orders' })).toHaveAttribute(
      'href',
      '/ops/orders?view=all&id=c0ffee00-0000-4000-8000-000000000001'
    )
    expect(screen.getByText('trade.buy.locked')).toBeVisible()
    expect(screen.getByText('Dead')).toBeVisible()
    expect(
      screen.getByText(/A dead event holds back the ones after it/)
    ).toBeVisible()
    expect(screen.getByText('Nothing has filled')).toBeVisible()
  })

  it('says so when the role does not read the audit log', () => {
    renderDetail({ ...stuck, auditTrail: null }, me(['ops_reviewer']))
    expect(
      screen.getByText('Your role does not read the audit log.')
    ).toBeVisible()
  })
})

describe('OrderDetail: an action the gate does not allow', () => {
  it('closes the button on an order the sweeper still asks about, and says for how long', () => {
    const order = {
      state: 'submitted' as const,
      createdAt: new Date(NOW.getTime() - 45 * 60 * 60_000),
    }
    const message = orderGateMessage('ORDER_STILL_POLLED', { order, now: NOW })
    renderDetail({
      ...stuck,
      stuck: null,
      actions: {
        cancelAtBroker: {
          allowed: false,
          reason: 'ORDER_STILL_POLLED',
          message,
        },
      },
    })
    expect(message).toContain('That stops in 3 hours.')
    expect(cancelButton()).toBeDisabled()
    expect(cancelButton()).toHaveAccessibleDescription(
      expect.stringContaining(message)
    )
  })

  it('shows an auditor no button, and the reason instead', () => {
    const message =
      'Your role can look at orders but cannot end them at the broker.'
    renderDetail(
      {
        ...stuck,
        actions: {
          cancelAtBroker: {
            allowed: false,
            reason: 'ORDER_RESOLVE_NOT_PERMITTED',
            message,
          },
        },
      },
      me(['auditor'])
    )
    expect(
      screen.queryByRole('button', { name: /^Cancel at the broker/ })
    ).toBeNull()
    expect(screen.getByText(message)).toBeVisible()
  })
})

describe('OrderDetail: ending an order', () => {
  it('sends the note and the version, and shows the order the broker left', async () => {
    fetchMock.mockResolvedValueOnce(json(filledMeanwhile))
    // The kill switch is on, so no code is asked for
    renderDetail(stuck, me(['ops_admin'], false))

    await cancelWith('The broker gave no final answer')

    expect(
      await screen.findByText(
        'The broker answered. The order below shows where it stands.'
      )
    ).toBeVisible()
    expect(screen.queryByText(/has not ended this order yet/)).toBeNull()
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(await post.clone().json()).toEqual({
      expectedVersion: 1902,
      note: 'BROKER_NO_FINAL_ANSWER',
    })
    expect(post.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(cancelButton()).toBeDisabled())
    expect(screen.getByText('Filled')).toBeVisible()
    // Next to the answer, on screen at any width
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'End it at the broker' })
      ).toHaveFocus()
    )
  })

  it('puts the actions right after the facts, and the records after them', () => {
    renderDetail(stuck)
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'The order',
      'The broker',
      'Customer',
      'Fills',
      'End it at the broker',
      'Timeline',
      'Postings',
      'Outbox events',
      'Audit trail',
    ])
  })

  it('says so when the broker has not ended the order yet', async () => {
    fetchMock.mockResolvedValueOnce(json({ ...stuck, version: 1903 }))
    renderDetail(stuck, me(['ops_admin'], false))

    await cancelWith('The broker gave no final answer')

    expect(
      await screen.findByText(
        'The broker answered. The order below shows where it stands.'
      )
    ).toBeVisible()
    expect(
      screen.getByText(
        'The broker has not ended this order yet. Look again later, and press again if it is still open: the broker gets the same cancel.'
      )
    ).toBeVisible()
    expect(cancelButton()).toBeEnabled()
  })

  it('loads the order again on an old copy, and says it ended meanwhile', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json(filledMeanwhile))
    renderDetail(stuck, me(['ops_admin'], false))

    await cancelWith('The customer asked support to end it')

    expect(
      await screen.findByText(
        'This order was filled while you were looking at it. The latest version is shown now. There is nothing left to cancel.'
      )
    ).toBeVisible()
    expect(sent()).toEqual([
      `POST /api/ops/v1/orders/${ORDER_ID}/cancel-at-broker`,
      `GET /api/ops/v1/orders/${ORDER_ID}`,
    ])
    await waitFor(() => expect(cancelButton()).toBeDisabled())
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })

  it('says what the broker did not do, and sends nothing again by itself', async () => {
    const detail =
      'The broker did not answer. Nothing changed here, and trying again is safe.'
    fetchMock.mockResolvedValueOnce(
      problem(503, 'ORDER_BROKER_UNAVAILABLE', detail)
    )
    renderDetail(stuck, me(['ops_admin'], false))

    await cancelWith('The broker gave no final answer')

    // The dialog stays open with the answer, so the person can send again
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText(detail)).toBeVisible()
    expect(sent()).toHaveLength(1)
  })
})
