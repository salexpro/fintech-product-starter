import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { meQueryKey } from '~components/auth/use-me'
import { ALERT_GATE_MESSAGES } from '~domain/alerts/gate'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import type { Me } from '~lib/api/types'

import {
  alertWatchQueryOptions,
  openAlertsQueryOptions,
  pastAlertsQueryOptions,
  type Alert,
  type AlertWatch,
} from './alerts-query'
import { OpenAlerts } from './OpenAlerts'
import { PastAlerts } from './PastAlerts'
import { Watched } from './Watched'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString()

const TEXT =
  'Now: Background work is stopped.\nThe emergency stop has been on.\nhttps://app.example.org/ops/alerts'

const stopped = (change: Partial<Alert> = {}): Alert => ({
  id: 'a1000000-0000-4000-8000-000000000001',
  check: 'work_stopped',
  subject: 'outbox_paused',
  severity: 'now',
  title: 'Background work is stopped',
  detail: 'The emergency stop has been on since 23 Dec, 14:05 UTC.',
  todo: 'Turn it off in the outbox.',
  screen: '/ops/outbox',
  openedAt: minutesAgo(45),
  closedAt: null,
  taken: null,
  messages: [
    {
      id: '1',
      kind: 'opened',
      times: 1,
      text: TEXT,
      createdAt: minutesAgo(45),
      sentAt: minutesAgo(45),
      lastError: null,
    },
  ],
  version: 1,
  actions: { take: { allowed: true } },
  ...change,
})

const watch = (change: Partial<AlertWatch> = {}): AlertWatch => ({
  checkedAt: minutesAgo(2),
  channel: { adapter: 'webhook', waitingSince: null, lastError: null },
  outside: { isSet: true, calledAt: minutesAgo(3) },
  watched: [
    {
      id: 'work_stopped',
      name: 'Background work',
      toldWhen: 'It has been stopped for 30 minutes',
      now: 'Nothing is stopped.',
      status: 'fine',
    },
  ],
  ...change,
})

function show(
  what: ReactNode,
  data: { open?: Alert[]; past?: Alert[]; watch?: AlertWatch },
  roles: Role[] = ['ops_reviewer']
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const me: Me = {
    user: {
      id: 'riley',
      name: 'Riley Chen',
      email: 'riley@example.org',
      twoFactorEnabled: true,
    },
    roles,
    permissions: permissionsFor(roles),
    credentialKind: 'session',
    sessionExpiresAt: '2030-01-01T00:00:00.000Z',
    stepUpEnforced: false,
  }
  client.setQueryData(meQueryKey, me)
  const list = (alerts: Alert[] = []) => ({ alerts, nextCursor: null })
  client.setQueryData(openAlertsQueryOptions().queryKey, list(data.open))
  client.setQueryData(pastAlertsQueryOptions().queryKey, list(data.past))
  client.setQueryData(alertWatchQueryOptions().queryKey, data.watch ?? watch())
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>{what}</LiveRegion>
    </QueryClientProvider>
  )
  return client
}

describe('the open alerts', () => {
  it('say what is wrong, for how long, what to do and where, and what was sent', async () => {
    show(<OpenAlerts />, { open: [stopped()] })
    const card = screen.getByRole('region', {
      name: 'Background work is stopped',
    })
    for (const text of [
      'Now',
      'Open for 45 minutes',
      stopped().detail,
      stopped().todo,
      'Nobody is on it.',
    ]) {
      expect(within(card).getByText(text)).toBeVisible()
    }
    expect(
      within(card).getByRole('link', { name: 'Go to Outbox' })
    ).toHaveAttribute('href', '/ops/outbox')
    await userEvent.click(within(card).getByText('Messages (1)'))
    expect(
      within(card).getByText(/^Now: Background work is stopped/)
    ).toBeVisible()
  })

  it('show the last reminder, and how often it was said', async () => {
    const [began] = stopped().messages
    const reminder = {
      ...began,
      id: '9',
      kind: 'reminder' as const,
      times: 36,
      text: 'Still open after 18 hours: Background work is stopped.',
    }
    show(<OpenAlerts />, {
      open: [stopped({ messages: [reminder, began] })],
    })
    await userEvent.click(screen.getByText('Messages (37)'))
    expect(
      screen.getByText(/^Said again 36 times\. The last was sent/)
    ).toBeVisible()
    expect(screen.getByText(/^It began\. Sent/)).toBeVisible()
  })

  it('say of a message that has not got out why', async () => {
    const [began] = stopped().messages
    const unsent = { ...began, sentAt: null, lastError: 'HTTP_404' }
    show(<OpenAlerts />, { open: [stopped({ messages: [unsent] })] })
    await userEvent.click(screen.getByText('Messages (1)'))
    expect(screen.getByText('It began. Not sent yet (HTTP_404)')).toBeVisible()
  })

  it('show who took one, once the server has said so', async () => {
    show(<OpenAlerts />, { open: [stopped()] })
    fetchMock.mockResolvedValueOnce(
      Response.json(
        stopped({
          version: 2,
          taken: {
            by: { id: 'riley', name: 'Riley Chen' },
            at: new Date().toISOString(),
          },
          actions: {
            take: {
              allowed: false,
              reason: 'ALERT_ALREADY_YOURS',
              message: ALERT_GATE_MESSAGES.ALERT_ALREADY_YOURS,
            },
          },
        })
      )
    )
    await userEvent.click(screen.getByRole('button', { name: /I'm on it/ }))
    expect(
      await screen.findByText(/^Riley Chen has been on it for/)
    ).toBeVisible()
    const request = fetchMock.mock.calls[0][0] as Request
    expect(request.url).toMatch(/\/alerts\/a1000000-[^/]+\/take$/)
    expect(await request.json()).toEqual({ expectedVersion: 1 })
    expect(screen.getByRole('button', { name: /I'm on it/ })).toBeDisabled()
  })

  it('can be taken over from somebody else', () => {
    const taken = {
      by: { id: 'morgan', name: 'Morgan Diaz' },
      at: minutesAgo(10),
    }
    show(<OpenAlerts />, { open: [stopped({ taken })] })
    expect(
      screen.getByText('Morgan Diaz has been on it for 10 minutes.')
    ).toBeVisible()
    expect(screen.getByRole('button', { name: /Take it over/ })).toBeEnabled()
  })

  it('have no button for an auditor', () => {
    const take = {
      allowed: false,
      reason: 'ALERT_TAKE_NOT_PERMITTED',
      message: ALERT_GATE_MESSAGES.ALERT_TAKE_NOT_PERMITTED,
    } as const
    show(<OpenAlerts />, { open: [stopped({ actions: { take } })] }, [
      'auditor',
    ])
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(take.message)).toBeVisible()
  })

  it('say who was faster, when somebody took it meanwhile', async () => {
    show(<OpenAlerts />, { open: [stopped()] })
    const by = { id: 'morgan', name: 'Morgan Diaz' }
    const taken = { by, at: new Date().toISOString() }
    fetchMock.mockImplementation(async (request) =>
      (request as Request).method === 'POST'
        ? Response.json(
            { title: 'Conflict', status: 409, code: 'STALE_RECORD' },
            {
              status: 409,
              headers: { 'content-type': 'application/problem+json' },
            }
          )
        : Response.json({
            alerts: [stopped({ version: 2, taken })],
            nextCursor: null,
          })
    )
    const card = screen.getByRole('region', { name: stopped().title })
    await userEvent.click(screen.getByRole('button', { name: /I'm on it/ }))
    expect(
      await within(card).findByText(
        /^Morgan Diaz took this while you were looking at it\./
      )
    ).toBeVisible()
    expect(screen.getByRole('button', { name: /Take it over/ })).toBeEnabled()
  })

  it('are none when no alert is open', () => {
    show(<OpenAlerts />, {})
    expect(screen.getByText('No alert is open')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('do not go on saying so when the page cannot ask again', async () => {
    const client = show(<OpenAlerts />, {})
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await client.refetchQueries()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^This could not be loaded again\. It shows how things stood on /
    )
  })
})

describe('what is watched', () => {
  it('says when the app looked, where messages go and who notices its silence', () => {
    show(<Watched isDemo={false} />, {})
    for (const text of [
      '2 minutes ago',
      'A chat, by its incoming webhook',
      'A service outside tells somebody. It was called 3 minutes ago.',
      'Nothing is stopped.',
      'Fine',
    ]) {
      expect(screen.getByText(text)).toBeVisible()
    }
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says it loud when nobody can be told', () => {
    show(<Watched isDemo={false} />, {
      watch: watch({
        channel: {
          adapter: 'webhook',
          waitingSince: minutesAgo(20),
          lastError: 'HTTP_404',
        },
      }),
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Messages do not get out\. The oldest was written 20 minutes ago, and the last try ended with HTTP_404\./
    )
  })

  it('does not pass a deployment without a channel off as one with', () => {
    const channel = { adapter: 'mock', waitingSince: null, lastError: null }
    const outside = { isSet: false, calledAt: null }
    show(<Watched isDemo={false} />, { watch: watch({ channel, outside }) })
    expect(
      screen.getByText(
        'Nowhere, so nobody is told. No chat is set up (ALERTS_PROVIDER).'
      )
    ).toBeVisible()
    expect(
      screen.getByText(
        'Nobody notices. No service outside is set up (HEARTBEAT_URL).'
      )
    ).toBeVisible()
  })

  it('says so of the demo without a word of settings', () => {
    const channel = { adapter: 'mock', waitingSince: null, lastError: null }
    const outside = { isSet: false, calledAt: null }
    show(<Watched isDemo />, { watch: watch({ channel, outside }) })
    expect(screen.getByText(/^Nowhere in the demo\./)).toBeVisible()
    expect(screen.getByText(/^Nobody in this demo\./)).toBeVisible()
  })
})

describe('the past alerts', () => {
  it('say how long each was open and who was on it', () => {
    const over = stopped({
      openedAt: '2026-12-20T10:00:00.000Z',
      closedAt: '2026-12-20T10:46:00.000Z',
      taken: {
        by: { id: 'morgan', name: 'Morgan Diaz' },
        at: '2026-12-20T10:10:00.000Z',
      },
    })
    show(<PastAlerts />, { past: [over] })
    const row = screen.getByRole('row', { name: /Background work is stopped/ })
    expect(within(row).getByText('46 minutes')).toBeVisible()
    expect(within(row).getByText('Morgan Diaz')).toBeVisible()
  })
})
