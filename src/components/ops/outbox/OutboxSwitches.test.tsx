import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { outboxGateMessage } from '~domain/outbox/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'

import { EmergencyStopBanner } from './EmergencyStopBanner'
import { OutboxSwitches } from './OutboxSwitches'
import {
  emergencyStopQueryKey,
  switchesQueryOptions,
  type OutboxSwitch,
} from './outbox-query'

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

// What the live region says, out of sight, is read from the region
configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const STOPS =
  'All background work, on every instance. Events are still added, and run in order once it is off. The daily clean-up still runs.'

const stop: OutboxSwitch = {
  key: 'outbox_paused',
  kind: 'emergency_stop',
  eventType: null,
  label: 'Emergency stop',
  stops: STOPS,
  on: false,
  changedBy: null,
  changedAt: null,
  version: 1,
  actions: { set: { allowed: true } },
}

const pause: OutboxSwitch = {
  key: 'outbox_handler_paused:order.created',
  kind: 'handler',
  eventType: 'order.created',
  label: 'order.created',
  stops: 'Events of type order.created. They wait in order.',
  on: false,
  changedBy: null,
  changedAt: null,
  version: 0,
  actions: { set: { allowed: true } },
}

const me = (roles: Role[]): Me => ({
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
  // The kill switch is on, so no code is asked for
  stepUpEnforced: false,
})

function renderSwitches(
  switches: OutboxSwitch[],
  roles: Role[] = ['ops_admin']
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, me(roles))
  client.setQueryData(switchesQueryOptions().queryKey, { switches })
  client.setQueryData(
    emergencyStopQueryKey,
    switches.some((item) => item.kind === 'emergency_stop' && item.on)
  )
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <EmergencyStopBanner initiallyOn={false} />
        <OutboxSwitches />
      </LiveRegion>
    </QueryClientProvider>
  )
  return client
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })

describe('OutboxSwitches: the emergency stop', () => {
  it('says what stops before it is turned on, and asks why', async () => {
    renderSwitches([stop, pause])
    await userEvent.click(
      screen.getByRole('button', { name: 'Turn on the emergency stop' })
    )
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'This stops all background work, on every instance.'
    )
    expect(dialog).toHaveTextContent('Customers can still sign in')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Turn on the emergency stop' })
    )
    expect(
      await within(dialog).findByText('Choose why it is set.')
    ).toBeVisible()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the value, the note and the version, and the banner shows at once', async () => {
    fetchMock.mockImplementation(async () =>
      json({
        ...stop,
        on: true,
        version: 2,
        changedBy: { id: 'user_morgan', name: 'Morgan Diaz' },
        changedAt: '2026-03-02T09:00:00.000Z',
      })
    )
    renderSwitches([stop, pause])
    expect(screen.queryByRole('alert')).toBeNull()

    await userEvent.click(
      screen.getByRole('button', { name: 'Turn on the emergency stop' })
    )
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
    await userEvent.click(
      await screen.findByRole('option', {
        name: 'Background work is doing harm',
      })
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Turn on the emergency stop' })
    )

    expect(
      await screen.findByText(
        'The emergency stop is on. Nothing runs until someone turns it off.'
      )
    ).toBeVisible()
    const [put] = fetchMock.mock.calls[0] as [Request]
    expect(put.method).toBe('PUT')
    expect(decodeURIComponent(new URL(put.url).pathname)).toBe(
      '/api/ops/v1/switches/outbox_paused'
    )
    expect(await put.clone().json()).toEqual({
      expectedVersion: 1,
      note: 'HANDLERS_DOING_HARM',
      value: true,
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The emergency stop is on.'
    )
    expect(
      screen.getByRole('button', { name: 'Turn off the emergency stop' })
    ).toBeVisible()
  })

  it('offers the notes that fit turning it off', async () => {
    renderSwitches([{ ...stop, on: true }, pause])
    await userEvent.click(
      screen.getByRole('button', { name: 'Turn off the emergency stop' })
    )
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
    expect(
      (await screen.findAllByRole('option')).map((option) => option.textContent)
    ).toEqual(['The cause is fixed', 'The planned work is done'])
  })
})

describe('OutboxSwitches: the pause of one type', () => {
  it('lists each handler with its state, and names the type in each button', () => {
    renderSwitches([
      stop,
      { ...pause, on: true },
      {
        ...pause,
        key: 'outbox_handler_paused:order.poll',
        eventType: 'order.poll',
        label: 'order.poll',
      },
    ])
    const table = screen.getByRole('table')
    expect(within(table).getByText('Paused')).toBeVisible()
    // Seen as Run again and Pause, heard with the type of the row
    expect(
      within(table).getByRole('button', { name: 'Run again Order placed' })
    ).toBeEnabled()
    expect(
      within(table).getByRole('button', {
        name: 'Pause Check with the broker due',
      })
    ).toBeEnabled()
  })
})

describe('OutboxSwitches: the headings', () => {
  it('puts each card under the Switches heading of the page', () => {
    renderSwitches([stop, pause])
    expect(
      screen.getByRole('heading', { level: 3, name: 'Emergency stop' })
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { level: 3, name: 'Pause one type of event' })
    ).toBeVisible()
  })
})

describe('OutboxSwitches: a change on an old copy', () => {
  it('loads the switches again, says someone changed it, and sends nothing again', async () => {
    const changed: OutboxSwitch = {
      ...stop,
      on: true,
      version: 2,
      changedBy: { id: 'user_riley', name: 'Riley Chen' },
      changedAt: '2026-03-02T09:00:00.000Z',
    }
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'STALE_RECORD',
            detail: 'This changed since you loaded it. Reload and try again.',
          }),
          {
            status: 409,
            headers: { 'content-type': 'application/problem+json' },
          }
        )
      )
      .mockImplementation(async () => json({ switches: [changed, pause] }))
    renderSwitches([stop, pause])

    await userEvent.click(
      screen.getByRole('button', { name: 'Turn on the emergency stop' })
    )
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
    await userEvent.click(
      await screen.findByRole('option', { name: 'Planned work on the system' })
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Turn on the emergency stop' })
    )

    expect(
      await screen.findByText(
        'This switch changed while you were looking at it. The latest version is shown now. Check it, then decide again.'
      )
    ).toBeVisible()
    // The fresh copy is on screen: on, with the button that turns it off
    expect(
      await screen.findByRole('button', { name: 'Turn off the emergency stop' })
    ).toBeVisible()
    expect(screen.getByText('On: nothing runs')).toBeVisible()
    const sent = fetchMock.mock.calls.map(
      ([input]) => (input as Request).method
    )
    expect(sent.filter((method) => method === 'PUT')).toHaveLength(1)
  })
})

describe('OutboxSwitches: a role that only reads', () => {
  it.each(['ops_reviewer', 'auditor'] as const)(
    'shows a %s the state and no button',
    (role) => {
      const refused = {
        allowed: false as const,
        reason: 'OUTBOX_MANAGE_NOT_PERMITTED' as const,
        message: outboxGateMessage('OUTBOX_MANAGE_NOT_PERMITTED'),
      }
      renderSwitches(
        [
          { ...stop, actions: { set: refused } },
          { ...pause, actions: { set: refused } },
        ],
        [role]
      )
      expect(screen.getByText('Off: background work runs')).toBeVisible()
      expect(screen.queryAllByRole('button', { name: /Turn|Pause/ })).toEqual(
        []
      )
      expect(
        screen.getAllByText(
          'Your role can look at background work but cannot change it.'
        ).length
      ).toBeGreaterThan(0)
    }
  )
})

describe('EmergencyStopBanner', () => {
  it('shows what the server read until the switches load', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <EmergencyStopBanner initiallyOn />
      </QueryClientProvider>
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The emergency stop is on.'
    )
    expect(
      screen.getByRole('link', { name: 'Go to the outbox' })
    ).toHaveAttribute('href', '/ops/outbox')
  })

  it('goes away once the switches say it is off', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    })
    client.setQueryData(emergencyStopQueryKey, false)
    render(
      <QueryClientProvider client={client}>
        <EmergencyStopBanner initiallyOn />
      </QueryClientProvider>
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
