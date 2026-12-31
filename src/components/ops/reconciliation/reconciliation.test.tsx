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

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { fakeBrowser } from '~test/support/fake-navigation'
import { rowsOf } from '~test/support/table-rows'

import { BreakDetail } from './BreakDetail'
import { DayDetail } from './DayDetail'
import { ProofList } from './parts'
import { ReconciliationView } from './ReconciliationView'
import {
  dayLine,
  dayPill,
  type BankLine,
  type ReconBreak,
  type ReconImport,
  type ReconStatement,
} from './recon-query'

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

const id = (n: number) =>
  `0b9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`

const line: BankLine = {
  id: id(1),
  statementId: id(2),
  kind: 'other',
  amount: '75.00',
  // Late in the evening in UTC, another day in most of the world
  bookedAt: '2026-03-02T23:30:00.000Z',
  valueDate: '2026-03-02',
  providerReference: null,
  ourReference: null,
  description: 'Incoming payment, no reference',
}

const ok = { allowed: true } as const
const no = (message: string) =>
  ({ allowed: false, reason: 'RECON_REASON_NOT_ALLOWED', message }) as const

const unknown: ReconBreak = {
  id: id(3),
  type: 'unknown_at_bank',
  typeLabel: 'Unknown bank line',
  state: 'open',
  bankAmount: '75.00',
  ledgerAmount: null,
  difference: '75.00',
  bookedAt: line.bookedAt,
  openedAt: '2026-03-03T00:15:00.000Z',
  endedAt: null,
  reason: null,
  reasonLabel: null,
  version: 1,
  meaning: 'The bank booked this line, and no single record here fits it.',
  nextStep: 'Ask the bank what this line is.',
  line: { ...line, statementDay: '2026-03-02T00:00:00.000Z' },
  otherLine: null,
  journal: null,
  transfer: null,
  order: null,
  matchedSince: false,
  offsets: [],
  reasons: ['OFFSET_AT_BANK', 'EXPLAINED_OUTSIDE'],
  actions: {
    OFFSET_AT_BANK: no('The bank has booked no unused line.'),
    BANK_FEE_ACCEPTED: no('This reason does not fit this break.'),
    EXPLAINED_OUTSIDE: ok,
  },
  timeline: [],
  auditTrail: null,
}

const proof = {
  bank: '1675.00',
  ledger: '1600.00',
  difference: '75.00',
  inFlight: '0.00',
  openBreaks: '75.00',
  accepted: '0.00',
  unexplained: '0.00',
  atOpening: '0.00',
}

const statement: ReconStatement = {
  id: id(2),
  sequence: 2,
  periodStart: '2026-03-02T00:00:00.000Z',
  periodEnd: '2026-03-03T00:00:00.000Z',
  status: 'open',
  openBreaks: 1,
  proof,
  openingBalance: '1600.00',
  importedAt: '2026-03-03T00:15:00.000Z',
  breaks: [unknown],
  waiting: [
    {
      side: 'ledger',
      kind: 'deposit.settled',
      amount: '20.00',
      at: line.bookedAt,
      breakFrom: '2026-03-06T00:00:00.000Z',
      transferId: id(9),
      orderId: null,
    },
  ],
  lines: [{ ...line, matchedBy: null, journalId: null, breakId: id(3) }],
  moreLines: false,
}

const fine: ReconImport = {
  problem: null,
  message: null,
  coveredTo: '2026-03-03T00:00:00.000Z',
  nextRunAt: '2026-03-03T00:30:00.000Z',
  notCovered: 2,
}

type OpenTotal = { breaks: number; amount: string; net: string }
let open: OpenTotal
let role: Role
let record: ReconBreak
let importStatus: ReconImport
let sent: unknown[]
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

beforeEach(() => {
  fakeBrowser.reset('/ops/reconciliation')
  open = { breaks: 1, amount: '75.00', net: '75.00' }
  role = 'ops_admin'
  record = unknown
  importStatus = fine
  sent = []
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const request = input as Request
    const { pathname } = new URL(request.url)
    if (pathname === '/api/v1/me') {
      return json({
        user: {
          id: 'staff',
          email: 'staff@example.org',
          name: 'Staff',
          twoFactorEnabled: true,
        },
        roles: [role],
        permissions: permissionsFor([role]),
        credentialKind: 'session',
        sessionExpiresAt: '2027-01-01T00:00:00.000Z',
        // The code dialog has tests of its own
        stepUpEnforced: false,
      })
    }
    if (pathname.endsWith('/resolve')) {
      const body = (await request.json()) as Record<string, unknown>
      sent.push(body)
      record = {
        ...record,
        state: 'resolved',
        reason: 'EXPLAINED_OUTSIDE',
        reasonLabel: 'Accepted as explained outside this app',
        nextStep: null,
        version: 2,
        actions: {
          OFFSET_AT_BANK: no('This break has ended.'),
          BANK_FEE_ACCEPTED: no('This break has ended.'),
          EXPLAINED_OUTSIDE: no('This break has ended.'),
        },
      }
      return json(record)
    }
    if (pathname.includes('/breaks/')) return json(record)
    if (pathname.endsWith('/breaks')) {
      return json({ breaks: [unknown], nextCursor: null, open })
    }
    if (pathname.endsWith('/statements')) {
      return json({
        import: importStatus,
        statements: [statement],
        nextCursor: null,
      })
    }
    return json(statement)
  })
})
afterEach(() => fakeBrowser.restore())

const show = (screenOf: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {screenOf}
      <LiveRegion />
    </QueryClientProvider>
  )

describe('the days', () => {
  it('list each day in UTC with both balances, and say what is not covered', async () => {
    show(<ReconciliationView />)
    const link = await screen.findByRole('link', { name: 'Mar 2, 2026' })
    expect(link).toHaveAttribute('href', `/ops/reconciliation/days/${id(2)}`)
    const [headings, day] = rowsOf(screen.getByRole('table'))
    expect(headings).toEqual(['Day', 'Outcome', 'Bank', 'Ledger', 'Difference'])
    expect(day.slice(2)).toEqual(['$1,675.00', '$1,600.00', '+$75.00'])
    expect(
      screen.getByText(
        /^Statements until .+\. 2 newer movements are not on one/
      )
    ).toBeVisible()
  })

  it.each([
    ['refused', 'A statement is missing.', /has stopped\. A statement is/],
    ['no_statement', null, /No bank statement has come for more than 36/],
  ] as const)(
    'warn when the import needs a person: %s',
    async (problem, message, text) => {
      importStatus = { ...fine, problem, message }
      show(<ReconciliationView />)
      expect(await screen.findByText(text)).toBeVisible()
    }
  )

  it('keep the breaks one tab away, in the URL', async () => {
    show(<ReconciliationView />)
    await userEvent.click(await screen.findByRole('tab', { name: 'Breaks' }))
    expect(
      await screen.findByRole('link', { name: 'Unknown bank line' })
    ).toHaveAttribute('href', `/ops/reconciliation/breaks/${id(3)}`)
    expect(fakeBrowser.search).toContain('view=breaks')
  })
})

describe('the breaks', () => {
  const toolbar = async (search = 'view=breaks') => {
    fakeBrowser.reset('/ops/reconciliation', search)
    show(<ReconciliationView />)
    await screen.findByRole('link', { name: 'Unknown bank line' })
    return screen.queryByText(/open breaks?/)?.textContent
  }

  it.each<[string, OpenTotal, string | undefined]>([
    [
      'as the overview does, and as the days add them up',
      { breaks: 2, amount: '76.00', net: '74.00' },
      '$76.00 in 2 open breaks, +$74.00 net',
    ],
    [
      'once, when they all go one way',
      { breaks: 1, amount: '1.00', net: '-1.00' },
      '$1.00 in 1 open break',
    ],
    [
      'not at all, without any',
      { breaks: 0, amount: '0.00', net: '0.00' },
      undefined,
    ],
  ])('say what the open ones come to: %s', async (_, total, words) => {
    open = total
    expect(await toolbar()).toBe(words)
  })

  it('say it of all of them, so not over a list that is narrowed', async () => {
    expect(await toolbar('view=breaks&type=unknown_at_bank')).toBeUndefined()
  })
})

describe('one day', () => {
  it('says which day and how far apart, then its breaks, what waits, the sum and the lines', async () => {
    show(<DayDetail statementId={id(2)} />)
    const title = await screen.findByRole('heading', { level: 1 })
    expect(title).toHaveTextContent(
      /^Statement of Mar 2, 2026, \$[\d.,]+ apart$/
    )
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'Breaks of this day',
      'Waiting for the other side',
      'Why the two differ',
      'What the bank booked',
    ])
    expect(screen.getByText('Not explained')).toBeVisible()
    expect(
      screen.getByRole('table', { name: 'Waiting for the other side' })
    ).toHaveTextContent('Us, not the bank yet')
    expect(
      screen.getByRole('link', { name: 'No, see the break' })
    ).toHaveAttribute('href', `/ops/reconciliation/breaks/${id(3)}`)
  })

  it('names what differed before the first statement, only when something did', () => {
    const label = 'Of that, from before the first statement'
    const { unmount } = render(<ProofList proof={proof} />)
    expect(screen.queryByText(label)).toBeNull()
    unmount()
    const sums = { ...proof, unexplained: '-60.00', atOpening: '-60.00' }
    render(<ProofList proof={sums} />)
    expect(screen.getByText(label)).toBeVisible()
    const line = (proof: typeof sums) =>
      dayLine({ status: 'unexplained', openBreaks: 0, proof })
    expect(line(sums)).toMatch(/when the first statement began/)
    // More than that is missing: the start does not explain it
    expect(line({ ...sums, unexplained: '-70.00' })).not.toMatch(/first/)
  })

  it('is green only when everything has its match, and agrees only at zero', () => {
    const same = { ...proof, difference: '0.00' }
    const pill = (status: ReconStatement['status'], openBreaks = 0) =>
      dayPill({ status, openBreaks, proof: same })
    expect(pill('clean')).toEqual({ status: 'settled', label: 'Agrees' })
    for (const status of [
      'waiting',
      'carried',
      'accepted',
      'open',
      'unexplained',
    ] as const) {
      expect(pill(status).status, status).not.toBe('settled')
    }
    expect(pill('open', 2).label).toBe('2 open breaks')

    expect(dayPill({ status: 'clean', openBreaks: 0, proof }).label).toBe(
      'All matched'
    )
    const line = (status: ReconStatement['status'], sums = same) =>
      dayLine({ status, openBreaks: 0, proof: sums })
    expect(line('clean')).toMatch(/agree, to the cent/)
    expect(line('clean', proof)).not.toMatch(/agree/)
    // Zero by chance: two missing movements of one amount
    expect(line('waiting')).not.toMatch(/agree/)
    // A break of the viewer's own is not in the lists below
    expect(line('open')).toMatch(/your lists leave it out/)
    expect(line('open')).not.toMatch(/below/)
  })
})

describe('one break', () => {
  it('says what it is and what to do, and shows both sides', async () => {
    show(<BreakDetail breakId={id(3)} />)
    expect(
      await screen.findByRole('heading', { name: 'Unknown bank line: +$75.00' })
    ).toBeVisible()
    expect(screen.getByText('Ask the bank what this line is.')).toBeVisible()
    expect(
      screen.getByText('No record here fits the line of the bank.')
    ).toBeVisible()
    expect(screen.getByText('Mar 2, 2026, 11:30 PM UTC')).toBeVisible()
  })

  it('leads to the transfer when that is where the work is', async () => {
    record = {
      ...unknown,
      type: 'not_in_ledger',
      transfer: {
        id: id(9),
        kind: 'deposit',
        state: 'parked',
        amount: '600.14',
      },
      reasons: [],
    }
    show(<BreakDetail breakId={id(3)} />)
    expect(
      await screen.findByRole('link', { name: 'Open the transfer' })
    ).toHaveAttribute('href', `/ops/transfers/${id(9)}`)
    expect(screen.queryByRole('button', { name: /Accept/ })).toBeNull()
  })

  it('accepts it after a confirm, and says so once the server answered', async () => {
    show(<BreakDetail breakId={id(3)} />)
    await userEvent.click(
      await screen.findByRole('button', { name: /Accept as explained/ })
    )
    const dialog = await screen.findByRole('dialog')
    expect(sent).toEqual([])
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Accept as explained' })
    )
    await waitFor(() =>
      expect(sent).toEqual([
        { reason: 'EXPLAINED_OUTSIDE', expectedVersion: 1 },
      ])
    )
    expect(
      (await screen.findAllByText('Accepted as explained. Nothing was booked.'))
        .length
    ).toBeGreaterThan(0)
    expect(
      screen.getByRole('button', { name: /Accept as explained/ })
    ).toBeDisabled()
  })

  it.each([
    ['another line', { ...line, statementDay: line.bookedAt }, /cancels this/],
    ['the missing side', null, /the two match exactly/],
  ] as const)('says how it cleared: by %s', async (_, otherLine, text) => {
    record = { ...unknown, state: 'cleared', nextStep: null, otherLine }
    show(<BreakDetail breakId={id(3)} />)
    expect(await screen.findByText(text)).toBeVisible()
    expect(screen.queryByText(/by itself/)).toBeNull()
  })

  it('names the line it is paired with', async () => {
    record = {
      ...unknown,
      offsets: [{ ...line, id: id(7), amount: '-75.00' }],
      actions: { ...unknown.actions, OFFSET_AT_BANK: ok },
    }
    show(<BreakDetail breakId={id(3)} />)
    await userEvent.click(
      await screen.findByRole('button', { name: /Pair with the line/ })
    )
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox'))
    await userEvent.click(
      await screen.findByRole('option', {
        name: '$75.00 out, other, Mar 2, 2026',
      })
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: /Pair with the line/ })
    )
    await waitFor(() =>
      expect(sent).toEqual([
        { reason: 'OFFSET_AT_BANK', offsetLineId: id(7), expectedVersion: 1 },
      ])
    )
  })

  it('shows a reader the reasons and no button', async () => {
    role = 'auditor'
    const closed = no('Your role can look at breaks but cannot end them.')
    record = {
      ...unknown,
      actions: {
        OFFSET_AT_BANK: closed,
        BANK_FEE_ACCEPTED: closed,
        EXPLAINED_OUTSIDE: closed,
      },
    }
    show(<BreakDetail breakId={id(3)} />)
    expect(
      await screen.findByText(
        'Your role can look at breaks but cannot end them.'
      )
    ).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
