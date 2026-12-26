import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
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

import type { AuditEntry, AuditEntrySummary } from './audit-query'
import { AuditEntryDetail } from './AuditEntryDetail'
import { AuditList } from './AuditList'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const EVENT_ID = '6f1c2a52-4c11-4f7e-9d0a-2a7e5c1d3b64'

const row = (
  id: string,
  overrides: Partial<AuditEntrySummary> = {}
): AuditEntrySummary => ({
  id,
  at: '2026-03-02T09:00:00.000Z',
  actor: { type: 'operator', id: 'user_morgan', name: 'Morgan Diaz' },
  action: 'outbox.event.requeued',
  severity: 'high',
  trigger: 'api',
  requestId: 'req_1',
  target: {
    type: 'outbox_event',
    id: EVENT_ID,
    opsPath: `/ops/outbox/${EVENT_ID}`,
  },
  ...overrides,
})

/** The answers the server gives, by path and query string. */
let pages: Record<string, unknown> = {}
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const requested = () =>
  fetchMock.mock.calls.map(([input]) => new URL((input as Request).url))

beforeEach(() => {
  fakeBrowser.reset('/ops/audit')
  pages = {
    '/api/ops/v1/audit?': {
      entries: [
        row('42'),
        row('41', {
          actor: { type: 'system', id: null, name: null },
          action: 'outbox.event.dead',
          trigger: 'system',
        }),
      ],
      nextCursor: null,
    },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    // The start of a period is a time, so it is matched by its presence
    const params = new URLSearchParams(url.searchParams)
    if (params.has('from')) params.set('from', 'set')
    const page = pages[`${url.pathname}?${params}`]
    if (!page) {
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Server error',
          status: 500,
          code: 'INTERNAL_ERROR',
          detail: 'Something went wrong on the server.',
        }),
        { status: 500, headers: { 'content-type': 'application/problem+json' } }
      )
    }
    return new Response(JSON.stringify(page), {
      headers: { 'content-type': 'application/json' },
    })
  })
})
afterEach(() => fakeBrowser.restore())

function renderWith(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

describe('AuditList', () => {
  it('lists rows newest first, with who, what and how serious, linking to each', async () => {
    renderWith(<AuditList />)
    const table = await screen.findByRole('table')
    expect(
      await within(table).findByText('Outbox event requeued')
    ).toBeVisible()
    expect(within(table).getByText('Morgan Diaz')).toBeVisible()
    expect(within(table).getByText('The system')).toBeVisible()
    expect(within(table).getAllByText('High')).toHaveLength(2)
    expect(within(table).getAllByRole('link')[0]).toHaveAttribute(
      'href',
      '/ops/audit/42'
    )
  })

  it.each([
    ['Who', 'Staff', 'actorType=operator', 'actorType', 'operator'],
    ['Severity', 'High and above', 'severity=high', 'minSeverity', 'high'],
    [
      'Record',
      'Switch',
      'targetType=system_switch',
      'targetType',
      'system_switch',
    ],
  ] as const)(
    'keeps the %s filter in the URL and sends it',
    async (label, option, search, param, value) => {
      pages[`/api/ops/v1/audit?${param}=${value}`] = {
        entries: [row('40')],
        nextCursor: null,
      }
      renderWith(<AuditList />)
      await screen.findByText('Outbox event marked dead')

      await userEvent.click(screen.getByRole('combobox', { name: label }))
      await userEvent.click(await screen.findByRole('option', { name: option }))

      expect(fakeBrowser.search).toBe(search)
      expect(
        requested().some((url) => url.searchParams.get(param) === value)
      ).toBe(true)
    }
  )

  it('turns a period into a start time when it asks', async () => {
    pages['/api/ops/v1/audit?from=set'] = { entries: [], nextCursor: null }
    fakeBrowser.reset('/ops/audit', 'period=24h')
    renderWith(<AuditList />)
    expect(
      await screen.findByText('No entry matches these filters')
    ).toBeVisible()
    const from = requested().at(-1)!.searchParams.get('from')!
    const ago = Date.now() - new Date(from).getTime()
    expect(ago).toBeGreaterThanOrEqual(86_400_000 - 1_000)
    expect(ago).toBeLessThan(86_400_000 + 60_000)
  })

  it('shows the person from a link, and drops them on request', async () => {
    pages['/api/ops/v1/audit?actorId=user_morgan'] = {
      entries: [row('39')],
      nextCursor: null,
    }
    fakeBrowser.reset('/ops/audit', 'actor=user_morgan')
    renderWith(<AuditList />)
    expect(await screen.findByText('user_morgan')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    expect(fakeBrowser.search).toBe('')
  })

  it('finds the rows of one record by its id', async () => {
    pages[`/api/ops/v1/audit?targetId=${EVENT_ID}`] = {
      entries: [row('38')],
      nextCursor: null,
    }
    renderWith(<AuditList />)
    await screen.findByText('Outbox event marked dead')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Record id' }),
      `${EVENT_ID}{Enter}`
    )
    expect(fakeBrowser.search).toBe(`targetId=${EVENT_ID}`)
  })

  it('says the log is empty, and shows an error with a retry', async () => {
    pages['/api/ops/v1/audit?'] = { entries: [], nextCursor: null }
    const { unmount } = renderWith(<AuditList />)
    expect(await screen.findByText('The log is empty')).toBeVisible()
    unmount()

    fakeBrowser.reset('/ops/audit', 'action=auth.sessions.revoked')
    renderWith(<AuditList />)
    expect(
      await screen.findByText('The log entries did not load')
    ).toBeVisible()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeVisible()
  })
})

describe('AuditEntryDetail', () => {
  const entry: AuditEntry = {
    ...row('42'),
    changes: [
      { field: 'status', label: 'Status', before: 'dead', after: 'pending' },
      { field: 'note', label: 'Note', before: null, after: 'FIX_RELEASED' },
    ],
  }

  it('says what was done, by whom, to which record, and what changed, in words', async () => {
    pages['/api/ops/v1/audit/42?'] = entry
    renderWith(<AuditEntryDetail auditId="42" />)
    // The words first, and the code of the action small behind them
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      /^Outbox event requeued outbox\.event\.requeued$/
    )
    expect(
      screen.getByRole('link', { name: 'Open the record' })
    ).toHaveAttribute('href', `/ops/outbox/${EVENT_ID}`)
    expect(
      screen.getByRole('link', { name: 'Everything Morgan Diaz did' })
    ).toHaveAttribute('href', '/ops/audit?actor=user_morgan')
    expect(
      screen.getByRole('link', { name: 'Everything about this record' })
    ).toHaveAttribute(
      'href',
      `/ops/audit?targetType=outbox_event&targetId=${EVENT_ID}`
    )
    const table = within(screen.getByRole('table'))
    expect(
      table.getAllByRole('columnheader').map((header) => header.textContent)
    ).toEqual(['Field', 'Before', 'After'])
    const [, status, note] = table.getAllByRole('row')
    expect(within(status).getByRole('rowheader')).toHaveTextContent('Status')
    // On a phone each value says its heading, so the heading is in the cell
    const [before, after] = within(status).getAllByRole('cell')
    expect(before).toHaveTextContent(/Dead$/)
    expect(after).toHaveTextContent(/Pending$/)
    // Nothing before it is an empty cell, and not the word None
    const [nothing, words] = within(note).getAllByRole('cell')
    expect(nothing).not.toHaveTextContent(/None|FIX/)
    expect(words).toHaveTextContent(/A fix was released FIX_RELEASED$/)
  })

  it('has one column of values for a record that is new', async () => {
    pages['/api/ops/v1/audit/42?'] = {
      ...entry,
      changes: [
        { field: 'asset', label: 'Asset', before: null, after: 'ACUSD' },
        { field: 'amount', label: 'Amount', before: null, after: '85.000000' },
        {
          field: 'requestedBy',
          label: 'Asked for by',
          before: null,
          after: 'user_morgan',
        },
      ],
    }
    renderWith(<AuditEntryDetail auditId="42" />)
    const table = within(await screen.findByRole('table'))
    expect(
      table.getAllByRole('columnheader').map((header) => header.textContent)
    ).toEqual(['Field', 'Value'])
    // The amount says what it is in, and the person has a name here
    expect(
      table.getAllByRole('rowheader').map((header) => header.textContent)
    ).toEqual(['Amount', 'Asked for by'])
    const [amount, asker] = table.getAllByRole('cell')
    expect(amount).toHaveTextContent(/85\.00 ACUSD$/)
    expect(asker).toHaveTextContent(/Morgan Diaz$/)
  })

  it('says when a row has no field to show', async () => {
    pages['/api/ops/v1/audit/42?'] = { ...entry, changes: [] }
    renderWith(<AuditEntryDetail auditId="42" />)
    expect(
      await screen.findByText(/holds nothing on the list of plain fields/)
    ).toBeVisible()
  })
})
