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
import { outboxGateMessage } from '~domain/outbox/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'

import { OutboxEventDetail } from './OutboxEventDetail'
import {
  outboxEventQueryOptions,
  type OutboxEvent,
  type OutboxEventActionAnswer,
} from './outbox-query'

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

const EVENT_ID = '6f1c2a52-4c11-4f7e-9d0a-2a7e5c1d3b64'
const ORDER_ID = 'b5d7c1e2-0000-4000-8000-000000000001'

const refusedNotDead = (
  status: OutboxEvent['status']
): OutboxEventActionAnswer => ({
  allowed: false,
  reason: 'OUTBOX_EVENT_NOT_DEAD',
  message: outboxGateMessage('OUTBOX_EVENT_NOT_DEAD', status),
})

const dead: OutboxEvent = {
  eventId: EVENT_ID,
  type: 'order.created',
  aggregate: {
    type: 'order',
    id: ORDER_ID,
    opsPath: `/ops/orders/${ORDER_ID}`,
  },
  status: 'dead',
  attempts: 33,
  maxAttempts: 33,
  nextAttemptAt: '2026-03-02T09:00:00.000Z',
  createdAt: '2026-03-02T08:00:00.000Z',
  processedAt: null,
  handled: true,
  claimedAt: null,
  startedAt: null,
  lastError: 'error: connection refused [ECONNREFUSED]; via Error: Broker',
  payloadIds: [{ key: 'orderId', value: ORDER_ID }],
  retryWindow: { shortestMinutes: 62, longestMinutes: 125 },
  requeues: 0,
  version: 136,
  actions: { requeue: { allowed: true } },
  auditTrail: null,
}

const requeued: OutboxEvent = {
  ...dead,
  status: 'pending',
  attempts: 0,
  requeues: 1,
  version: 137,
  actions: { requeue: refusedNotDead('pending') },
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

function renderDetail(event: OutboxEvent, viewer: Me = me(['ops_admin'])) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)
  client.setQueryData(outboxEventQueryOptions(EVENT_ID).queryKey, event)
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <OutboxEventDetail eventId={EVENT_ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
  return client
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

const requeueButton = () => screen.getByRole('button', { name: /^Requeue/ })

const sent = () =>
  fetchMock.mock.calls.map(([input]) => {
    const request = input as Request
    return `${request.method} ${new URL(request.url).pathname}`
  })

async function requeueWith(note: string) {
  await userEvent.click(requeueButton())
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(
    within(dialog).getByRole('combobox', { name: /What changed/ })
  )
  await userEvent.click(await screen.findByRole('option', { name: note }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Requeue' }))
}

describe('OutboxEventDetail: the event', () => {
  it('says what it is in words with the type small, and shows its record, the attempts, the error and the ids', () => {
    renderDetail(dead)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Order placed order\.created$/
    )
    expect(screen.getByText('Dead')).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Open the order' })
    ).toHaveAttribute('href', `/ops/orders/${ORDER_ID}`)
    expect(screen.getByText('33 of 33')).toBeVisible()
    expect(
      screen.getByText(
        'error: connection refused [ECONNREFUSED]; via Error: Broker'
      )
    ).toBeVisible()
    // The key of the payload in words: orderId
    expect(
      screen.getByRole('region', { name: 'Ids in the payload' })
    ).toHaveTextContent(/^Ids in the payloadOrder id/)
  })

  it('says how often it was requeued before, so a requeue that did not help shows', () => {
    renderDetail({ ...dead, requeues: 2, version: 2 * 136 + 136 })
    expect(screen.getByRole('region', { name: 'Event' })).toHaveTextContent(
      /Requeued2 times/
    )
  })

  it.each([
    ['pending', true, /^It runs again by itself/],
    // The two that an alert about late work sends somebody to
    ['pending', false, /^Nothing in this version handles it/],
    ['processing', true, /started an hour ago, the worker stands still/],
    ['done', true, /^It was handled/],
  ] as const)(
    'says what becomes of one that is %s, with a handler: %s, and offers no requeue',
    (status, handled, words) => {
      renderDetail({ ...dead, status, handled })
      expect(screen.getByText(words)).toBeVisible()
      expect(screen.queryByRole('region', { name: 'What to do' })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Requeue/ })).toBeNull()
    }
  )

  it('has no place for an error on an event that was handled without one', () => {
    renderDetail({ ...dead, status: 'done', lastError: null })
    expect(screen.queryByRole('region', { name: 'Last error' })).toBeNull()
  })

  it('names a record that has no page without a link', () => {
    renderDetail({
      ...dead,
      aggregate: { type: 'customer', id: 'c-1', opsPath: null },
    })
    expect(screen.queryByRole('link', { name: 'Open the customer' })).toBeNull()
    expect(screen.getByText('c-1')).toBeVisible()
  })
})

describe('OutboxEventDetail: before a requeue', () => {
  it('says what a requeue without a fix costs, before the click', () => {
    renderDetail(dead)
    expect(
      screen.getByText(
        /A requeue without a fix uses another 33 attempts, over 62 to 125 minutes, and the event dies again/
      )
    ).toBeVisible()
    expect(requeueButton()).toBeEnabled()
  })

  it.each(['ops_reviewer', 'auditor'] as const)(
    'shows a %s no button, and the reason instead',
    (role) => {
      renderDetail(
        {
          ...dead,
          actions: {
            requeue: {
              allowed: false,
              reason: 'OUTBOX_MANAGE_NOT_PERMITTED',
              message: outboxGateMessage('OUTBOX_MANAGE_NOT_PERMITTED'),
            },
          },
        },
        me([role])
      )
      expect(screen.queryByRole('button', { name: /^Requeue/ })).toBeNull()
      expect(
        screen.getByText(
          'Your role can look at background work but cannot change it.'
        )
      ).toBeVisible()
    }
  )

  it('asks for what was fixed before anything is sent', async () => {
    renderDetail(dead, me(['ops_admin'], false))
    await userEvent.click(requeueButton())
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Requeue' })
    )
    expect(
      await within(dialog).findByText('Choose what was fixed.')
    ).toBeVisible()
    expect(sent()).toEqual([])
  })
})

describe('OutboxEventDetail: a requeue', () => {
  it('sends the version and the note, and shows the event the server sent back', async () => {
    fetchMock.mockImplementation(async () => json(requeued))
    // The kill switch is on, so no code is asked for
    renderDetail(dead, me(['ops_admin'], false))

    await requeueWith('A fix was released')

    expect(
      await screen.findByText(
        'Requeued. It runs with the next round of background work, and the events behind it follow.'
      )
    ).toBeVisible()
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(post.method).toBe('POST')
    expect(new URL(post.url).pathname).toBe(
      `/api/ops/v1/outbox/events/${EVENT_ID}/requeue`
    )
    expect(await post.clone().json()).toEqual({
      expectedVersion: 136,
      note: 'FIX_RELEASED',
    })
    // The button stays, closed with the reason, and the answer beside it
    await waitFor(() => expect(requeueButton()).toBeDisabled())
    expect(requeueButton()).toHaveAccessibleDescription(
      expect.stringContaining(
        'Only a dead event can be requeued. This one is waiting for its next attempt.'
      )
    )
    expect(screen.queryByText(/A requeue without a fix/)).toBeNull()
    expect(screen.getByText('Pending')).toBeVisible()
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'What to do' })).toHaveFocus()
    )
  })

  it('puts what to do first, then what matters for it, and the past at the end', () => {
    renderDetail(dead)
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'What to do',
      'Last error',
      'Ids in the payload',
      'Record',
      'Event',
      'Audit trail',
    ])
  })

  it('loads the event again on an old copy, and says it moved meanwhile', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json(requeued))
    renderDetail(dead, me(['ops_admin'], false))

    await requeueWith('The provider answers again')

    expect(
      await screen.findByText(
        'This event moved on while you were looking at it, and is pending now. The latest version is shown now. There is nothing left to requeue.'
      )
    ).toBeVisible()
    expect(sent()).toEqual([
      `POST /api/ops/v1/outbox/events/${EVENT_ID}/requeue`,
      `GET /api/ops/v1/outbox/events/${EVENT_ID}`,
    ])
    await waitFor(() => expect(requeueButton()).toBeDisabled())
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })

  it('shows the code of a refusal, and sends nothing again', async () => {
    const detail =
      'Only a dead event can be requeued. This one is being handled now.'
    fetchMock
      .mockResolvedValueOnce(problem(409, 'OUTBOX_EVENT_NOT_DEAD', detail))
      .mockResolvedValue(json(requeued))
    renderDetail(dead, me(['ops_admin'], false))

    await requeueWith('What made it fail has passed')

    expect(await screen.findByText(detail)).toBeVisible()
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })
})

describe('OutboxEventDetail: the audit trail', () => {
  it('shows it to a role that reads the audit log, with a link to each row', () => {
    renderDetail({
      ...dead,
      auditTrail: {
        entries: [
          {
            id: '41',
            at: '2026-03-02T09:00:00.000Z',
            actor: { type: 'system', id: null, name: null },
            action: 'outbox.event.dead',
            severity: 'high',
            trigger: 'system',
            requestId: null,
            changes: [
              { field: 'status', label: 'Status', before: null, after: 'dead' },
            ],
          },
        ],
        truncated: false,
      },
    })
    const trail = screen.getByRole('region', { name: 'Audit trail' })
    expect(
      within(trail).getByRole('link', { name: 'Outbox event marked dead' })
    ).toHaveAttribute('href', '/ops/audit/41')
    expect(within(trail).getByText('Status')).toBeVisible()
    expect(within(trail).getByText('Dead')).toBeVisible()
  })

  it('says so to a role that does not', () => {
    renderDetail(dead, me(['ops_reviewer']))
    const trail = screen.getByRole('region', { name: 'Audit trail' })
    expect(
      within(trail).getByText('Your role does not read the audit log.')
    ).toBeVisible()
  })
})

describe('OutboxEventDetail: an event that is not there', () => {
  it('says so, with no retry', async () => {
    fetchMock.mockResolvedValue(
      problem(404, 'NOT_FOUND', 'There is no event with this id.')
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(meQueryKey, me(['ops_admin']))
    render(
      <QueryClientProvider client={client}>
        <OutboxEventDetail eventId={EVENT_ID} />
      </QueryClientProvider>
    )
    expect(await screen.findByText('There is no such event')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull()
  })
})
