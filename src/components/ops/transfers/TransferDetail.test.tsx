import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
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
import { ledgerAheadMessage } from '~domain/ledger/words'
import { TRANSFER_GATE_MESSAGES } from '~domain/transfers/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'
import { answersPrompts, wantsCode } from '~test/support/code-prompt'

import { TransferDetail } from './TransferDetail'
import {
  transferQueryOptions,
  type OpsTransfer,
  type TransferActionAnswer,
} from './transfers-query'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

// Queries find what is on the page. What the live region says, out of
// sight, is read from the region itself.
configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

// The screen reads the cache unless a test lets a request through
const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const TRANSFER_ID = '5d1f0a77-3c2b-4e8a-9f10-2b7c4d9e0a11'
const CUSTOMER_ID = 'c0ffee00-0000-4000-8000-000000000001'
const allowed: TransferActionAnswer = { allowed: true }
const refused = (
  reason: keyof typeof TRANSFER_GATE_MESSAGES
): TransferActionAnswer => ({
  allowed: false,
  reason,
  message: TRANSFER_GATE_MESSAGES[reason],
})
const notAllowedThere = refused('TRANSFER_EXIT_NOT_ALLOWED')

const lockLine = (
  side: 'debit' | 'credit',
  bucket: 'available' | 'locked'
) => ({
  account: {
    code: `cust:${CUSTOMER_ID}`,
    name: 'Customer',
    kind: 'customer' as const,
    customerId: CUSTOMER_ID,
  },
  bucket: {
    code: bucket,
    name: bucket === 'available' ? 'Available' : 'Locked',
  },
  asset: 'USD',
  amount: '40.17',
  side,
})

const parked: OpsTransfer = {
  id: TRANSFER_ID,
  kind: 'withdrawal',
  rail: 'bank',
  state: 'parked',
  parkedFrom: 'submitting',
  reason: 'PROVIDER_RETRIES_EXHAUSTED',
  reasonLabel: 'The provider stayed down',
  customerId: CUSTOMER_ID,
  customerName: 'Jordan Lee',
  asset: 'USD',
  amount: '40.17',
  providerReference: null,
  createdAt: '2026-03-02T09:00:00.000Z',
  parkedAt: '2026-03-02T10:30:00.000Z',
  version: 3,
  providerKey: `payout:${TRANSFER_ID}`,
  attempt: 0,
  resumes: 0,
  nextAttemptAt: null,
  waitsUntil: null,
  completedAt: null,
  settledAt: null,
  counterparty: {
    kind: 'bank_account',
    label: 'Savings, Sample Credit Union',
    reference: '****9073',
  },
  customer: {
    id: CUSTOMER_ID,
    userId: 'user_jordan',
    name: 'Jordan Lee',
    email: 'jordan.lee@example.org',
    businessName: null,
    status: 'active',
    verified: true,
  },
  park: {
    from: 'submitting',
    reason: 'PROVIDER_RETRIES_EXHAUSTED',
    label: 'The provider stayed down',
    meaning:
      'Every try to hand it over failed in a way worth trying again. The provider may still have acted on it, so ask it first.',
    at: '2026-03-02T10:30:00.000Z',
    providerMayHave: false,
    attempts: 33,
    checks: null,
    because: null,
    returnReason: null,
  },
  holdId: null,
  hold: null,
  travelRule: null,
  payout: { payable: true, because: null, frozenSince: false },
  approval: { needed: false, because: null, pending: null },
  timeline: [
    {
      id: '1',
      state: 'created',
      at: '2026-03-02T09:00:00.000Z',
      title: 'Created',
      description: 'By Jordan Lee.',
      tone: 'done',
    },
    {
      id: '2',
      state: 'parked',
      at: '2026-03-02T10:30:00.000Z',
      title: 'Parked',
      description: 'The provider stayed down.',
      tone: 'attention',
    },
  ],
  postings: [
    {
      id: 'a1b2c3d4-0000-4000-8000-000000000001',
      kind: 'withdrawal.locked',
      reference: TRANSFER_ID,
      postedAt: '2026-03-02T09:00:00.000Z',
      memo: null,
      reversesJournalId: null,
      entries: [lockLine('debit', 'available'), lockLine('credit', 'locked')],
    },
  ],
  auditTrail: {
    entries: [
      {
        id: '7',
        at: '2026-03-02T10:30:00.000Z',
        actor: { type: 'system', id: null, name: null },
        action: 'transfers.transfer.parked',
        severity: 'high',
        trigger: 'system',
        requestId: null,
        changes: [
          {
            field: 'state',
            label: 'State',
            before: 'submitting',
            after: 'parked',
          },
        ],
      },
    ],
    truncated: false,
  },
  events: [
    {
      id: '12',
      eventId: '7f1d3a52-6f0f-5a55-9a37-0f0d0f0a0012',
      type: 'transfer.cleared',
      status: 'done',
      attempts: 33,
      lastError: null,
      createdAt: '2026-03-02T09:00:01.000Z',
      nextAttemptAt: '2026-03-02T09:00:01.000Z',
      processedAt: '2026-03-02T10:30:00.000Z',
    },
  ],
  exits: [
    { to: 'submitting', effect: 'resume', secondPerson: false },
    { to: 'settled', effect: 'settle', secondPerson: false },
    { to: 'failed', effect: 'fail', secondPerson: false },
  ],
  actions: {
    created: notAllowedThere,
    submitting: allowed,
    submitted: notAllowedThere,
    pending: notAllowedThere,
    settled: allowed,
    returned: notAllowedThere,
    failed: allowed,
  },
}

/** The same transfer, after someone else failed it. */
const failed: OpsTransfer = {
  ...parked,
  state: 'failed',
  parkedFrom: null,
  reason: 'CONFIRMED_WITH_BANK',
  reasonLabel: 'Confirmed with the bank',
  parkedAt: null,
  version: 4,
  park: null,
  payout: null,
  exits: [],
  completedAt: '2026-03-02T11:00:00.000Z',
  actions: Object.fromEntries(
    Object.keys(parked.actions).map((to) => [
      to,
      refused('TRANSFER_NOT_PARKED'),
    ])
  ) as OpsTransfer['actions'],
}

/** Every way out of the parked transfer, closed for one reason. */
const allClosed = (
  reason: keyof typeof TRANSFER_GATE_MESSAGES
): OpsTransfer['actions'] => ({
  ...parked.actions,
  submitting: refused(reason),
  settled: refused(reason),
  failed: refused(reason),
})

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

function renderDetail(transfer: OpsTransfer, viewer: Me = me(['ops_admin'])) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)
  client.setQueryData(transferQueryOptions(TRANSFER_ID).queryKey, transfer)
  const page = render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <TransferDetail transferId={TRANSFER_ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
  return { ...page, client }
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

const button = (name: RegExp) => screen.getByRole('button', { name })
const section = (name: string) => screen.getByRole('region', { name })

/** The requests the screen sent, as method and path. */
const sent = () =>
  fetchMock.mock.calls.map(([input]) => {
    const request = input as Request
    return `${request.method} ${new URL(request.url).pathname}`
  })

async function failWith(note: string) {
  await userEvent.click(button(/^(Mark|Ask to mark) failed/))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
  await userEvent.click(await screen.findByRole('option', { name: note }))
  await userEvent.click(
    within(dialog).getByRole('button', { name: /mark failed/i })
  )
}

describe('TransferDetail: a transfer that moves by itself', () => {
  it('asks again while it is under way, so its next postings show without a reload', async () => {
    const submitted: OpsTransfer = {
      ...parked,
      state: 'submitted',
      parkedFrom: null,
      reason: null,
      reasonLabel: null,
      parkedAt: null,
      park: null,
      // It moved a moment ago, so the page asks every two seconds
      timeline: [
        {
          id: 'step-1',
          state: 'submitted',
          at: new Date().toISOString(),
          title: 'Sent to the bank',
          tone: 'current',
        },
      ],
    }
    fetchMock.mockImplementation(async () => json(submitted))
    renderDetail(submitted)
    await waitFor(
      () =>
        expect(sent()).toContain(`GET /api/ops/v1/transfers/${TRANSFER_ID}`),
      { timeout: 4_000 }
    )
  })
})

describe('TransferDetail: what it shows', () => {
  it('says what it is, how much and whose, then what to do and why, and the past at the end', () => {
    renderDetail(parked)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Withdrawal of \$40\.17, Jordan Lee$/
    )
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'What to do',
      'Why it was parked',
      'Customer',
      'Transfer',
      'Provider',
      'Timeline',
      'Postings',
      'Outbox events',
      'Audit trail',
    ])
  })

  it('shows why it was parked, the ways out, the facts and the records', () => {
    renderDetail(parked)

    // Under the title: why it waits, and what that means
    expect(
      screen.getByText(`The provider stayed down. ${parked.park!.meaning}`)
    ).toBeVisible()
    const why = section('Why it was parked')
    expect(why).toHaveTextContent(/It wasSubmitting/)
    // Beside each way out one plain line, which the button is described by
    expect(button(/^Carry on/)).toHaveAccessibleDescription(
      /the payout is sent again, under the same key/
    )
    expect(button(/^Mark settled/)).toHaveAccessibleDescription(
      /post the settlement/
    )
    expect(button(/^Mark failed/)).toHaveAccessibleDescription(
      /give the money back/
    )
    expect(
      screen.getByText('The customer can be paid right now.')
    ).toBeVisible()
    // The facts, masked where they should be
    expect(section('Transfer')).toHaveTextContent(
      /ToSavings, Sample Credit Union\*\*\*\*9073/
    )
    expect(screen.getByTitle(`payout:${TRANSFER_ID}`)).toBeVisible()
    // The title and the card lead to their page, and the card to the list
    for (const link of screen.getAllByRole('link', { name: 'Jordan Lee' })) {
      expect(link).toHaveAttribute('href', `/ops/customers/${CUSTOMER_ID}`)
    }
    expect(
      screen.getByRole('link', { name: 'All their transfers' })
    ).toHaveAttribute('href', `/ops/transfers?view=all&customer=${CUSTOMER_ID}`)
    // The records
    expect(
      screen.getByRole('link', { name: 'Withdrawal locked' })
    ).toHaveAttribute('href', `/ops/ledger/${parked.postings![0].id}`)
    expect(
      screen.getByRole('table', { name: 'The lines of withdrawal locked' })
    ).toHaveTextContent(/The customer Available\$40\.17/)
    expect(
      screen.getByRole('link', { name: 'Transfer parked' })
    ).toHaveAttribute('href', '/ops/audit/7')
  })

  it('leaves out what the record does not have, and never says None', () => {
    renderDetail({
      ...parked,
      nextAttemptAt: null,
      settledAt: null,
      resumes: 0,
    })
    expect(screen.queryByText('Settled')).toBeNull()
    expect(screen.queryByText('Next check')).toBeNull()
    expect(screen.queryByText('Sent back by staff')).toBeNull()
    expect(screen.getByRole('region', { name: 'Provider' })).toBeVisible()
    expect(document.body).not.toHaveTextContent(/\bNone\b/)
  })

  it('leads to the decision a transfer waits for with a button, and with a link once it was made', () => {
    const hold = {
      id: '4b0e5c1f-0000-4000-8000-000000000009',
      state: 'open' as const,
      reason: 'SCREENING_PROVIDER_REVIEW',
      reasonLabel: 'Provider asked for a review',
      openedAt: '2026-03-02T09:05:00.000Z',
    }
    const held: OpsTransfer = {
      ...parked,
      state: 'held',
      park: null,
      holdId: hold.id,
      hold,
    }
    const way = () => screen.getByRole('link', { name: 'Open the hold' })
    const { unmount } = renderDetail(held)
    expect(
      screen.getByText(
        'Provider asked for a review. It waits until somebody decides on its hold.'
      )
    ).toBeVisible()
    expect(way()).toHaveAttribute('href', `/ops/holds/${hold.id}`)
    expect(way()).toHaveClass('bg-brand')
    unmount()
    renderDetail({
      ...held,
      state: 'settled',
      hold: { ...hold, state: 'released' },
    })
    expect(way()).not.toHaveClass('bg-brand')
  })

  it('does not say the provider gave no reference to one it was never told of', () => {
    const held = { ...parked, park: null, providerReference: null, attempt: 0 }
    const { unmount } = renderDetail({ ...held, state: 'held' })
    expect(section('Provider')).toHaveTextContent(
      /ReferenceNot handed over yet/
    )
    expect(section('Provider')).not.toHaveTextContent('Status checks')
    unmount()
    renderDetail({ ...held, state: 'submitted' })
    expect(section('Provider')).toHaveTextContent(/ReferenceIt gave none/)
  })

  it('says why a settled bank transfer is still checked: it is watched for a return', () => {
    renderDetail({
      ...parked,
      state: 'settled',
      parkedFrom: null,
      park: null,
      exits: [],
      settledAt: '2026-03-02T09:10:00.000Z',
      completedAt: '2026-03-02T09:10:00.000Z',
      attempt: 9,
      nextAttemptAt: '2026-03-02T11:00:00.000Z',
    })
    expect(
      screen.getByText(
        'The bank can still send it back, so it is asked until the return window closes.'
      )
    ).toBeVisible()
  })

  it('says until when a payout waits after a recovery, and why', () => {
    renderDetail({
      ...parked,
      state: 'submitting',
      parkedFrom: null,
      park: null,
      exits: [],
      waitsUntil: '2026-03-03T09:00:00.000Z',
    })
    expect(
      screen.getByText(/The customer got back into their account/)
    ).toHaveTextContent(/^It goes out after Mar 3/)
    expect(screen.queryByText(/Background work asks/)).toBeNull()
  })

  it('does not say so of a transfer that is not watched', () => {
    renderDetail(parked)
    expect(screen.queryByText(/return window closes/)).toBeNull()
  })

  it('leads from each background event to its page in the outbox, and says what a dead one does', () => {
    const dead = '7f1d3a52-6f0f-5a55-9a37-0f0d0f0a0013'
    renderDetail({
      ...parked,
      events: [
        ...(parked.events ?? []),
        {
          id: '13',
          eventId: dead,
          type: 'transfer.created',
          status: 'dead',
          attempts: 33,
          lastError: 'The provider did not answer',
          createdAt: '2026-03-02T09:00:02.000Z',
          nextAttemptAt: '2026-03-02T09:00:02.000Z',
          processedAt: null,
        },
      ],
    })
    const events = within(
      screen.getByRole('table', {
        name: 'The outbox events of this record, oldest first',
      })
    )
    // The words first, and the type of the event small behind them. By its
    // id in the outbox: its place in the line opens no page
    const [cleared, created] = events.getAllByRole('link')
    expect(cleared).toHaveTextContent(/^Cleared to go out transfer\.cleared$/)
    expect(cleared).toHaveAttribute(
      'href',
      `/ops/outbox/${parked.events![0].eventId}`
    )
    expect(created).toHaveTextContent(/^Transfer created transfer\.created/)
    expect(created).toHaveAttribute('href', `/ops/outbox/${dead}`)
    expect(events.getByText('The provider did not answer')).toBeVisible()
    expect(
      screen.getByText(/^A dead event holds back the ones after it\./)
    ).toBeVisible()
  })

  it('shows the last of many events, and the rest when asked', async () => {
    const events = Array.from({ length: 9 }, (_, index) => ({
      ...parked.events![0],
      id: String(index),
      eventId: `7f1d3a52-6f0f-5a55-9a37-0f0d0f0a010${index}`,
      // The second one is not done, so it is never left out
      status: index === 1 ? ('pending' as const) : ('done' as const),
    }))
    renderDetail({ ...parked, events })
    const rows = () =>
      within(section('Outbox events')).getAllByRole('link').length
    expect(rows()).toBe(6)
    expect(screen.getByText('3 earlier events are done.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(rows()).toBe(9)
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })

  it('puts debits and credits in columns of their own, named in every journal', () => {
    const undone = { ...parked.postings![0], id: 'journal-2' }
    renderDetail({
      ...parked,
      postings: [
        parked.postings![0],
        { ...undone, kind: 'withdrawal.locked.reverted' },
      ],
    })
    for (const name of [
      'The lines of withdrawal locked',
      'The lines of withdrawal locked, undone',
    ]) {
      const table = within(screen.getByRole('table', { name }))
      expect(
        table.getAllByRole('columnheader').map((header) => header.textContent)
      ).toEqual(['Account', 'Debit', 'Credit'])
      const [, debit, credit] = table.getAllByRole('row')
      expect(within(debit).getAllByRole('cell')[1]).toHaveTextContent('$40.17')
      expect(within(debit).getAllByRole('cell')[2]).toBeEmptyDOMElement()
      expect(within(credit).getAllByRole('cell')[1]).toBeEmptyDOMElement()
      expect(within(credit).getAllByRole('cell')[2]).toHaveTextContent('$40.17')
    }
  })

  it('says so instead of the trail to a role that does not read the audit log', () => {
    renderDetail({ ...parked, auditTrail: null }, me(['ops_reviewer']))
    expect(
      screen.getByText('Your role does not read the audit log.')
    ).toBeVisible()
    expect(screen.queryByText('Transfer parked')).toBeNull()
  })

  it('warns before a payout goes back to a customer who cannot be paid', () => {
    renderDetail({
      ...parked,
      payout: {
        payable: false,
        because: 'customer is restricted',
        frozenSince: false,
      },
    })
    expect(
      screen.getByText(
        /cannot be paid right now \(customer is restricted\)\. If you carry on, the payout parks again and nothing is sent\./
      )
    ).toBeVisible()
    // The server would let it go back: the payout parks it again
    expect(button(/^Carry on/)).toBeEnabled()
  })

  it('says that carrying on takes the payout past a freeze, before anyone does', async () => {
    renderDetail(parked)
    expect(screen.queryByText(/The account was frozen/)).toBeNull()
    cleanup()

    renderDetail({
      ...parked,
      payout: { payable: true, because: null, frozenSince: true },
    })
    await userEvent.click(button(/^Carry on/))
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      /Pay it out after all\. The account was frozen after the customer asked for it/
    )
  })

  it('says so as well when the page was open before the freeze', async () => {
    const { client } = renderDetail(parked)
    // Frozen, and going on again since. The page loads once more, as when its
    // window gets the focus, and the transfer itself has not changed
    act(() => {
      client.setQueryData(transferQueryOptions(TRANSFER_ID).queryKey, {
        ...parked,
        payout: { payable: true, because: null, frozenSince: true },
      })
    })
    await userEvent.click(button(/^Carry on/))
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      /The account was frozen after the customer asked for it/
    )
  })

  it('warns that the provider may have taken the payout, before anyone fails it', () => {
    renderDetail({
      ...parked,
      park: { ...parked.park!, providerMayHave: true },
    })
    expect(
      screen.getByText(/The provider may have taken this payout/)
    ).toHaveTextContent('pays the customer twice')
  })

  it('says in each confirm what the page warns of, for the way out it is about', async () => {
    renderDetail({
      ...parked,
      payout: {
        payable: false,
        because: 'customer is restricted',
        frozenSince: false,
      },
      park: { ...parked.park!, providerMayHave: true },
    })

    await userEvent.click(button(/^Carry on/))
    const resume = await screen.findByRole('dialog')
    expect(resume).toHaveTextContent(
      /cannot be paid right now \(customer is restricted\)/
    )
    expect(resume).not.toHaveTextContent(/may have taken this payout/)
    await userEvent.click(
      within(resume).getByRole('button', { name: 'Cancel' })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(button(/^Mark failed/))
    const fail = await screen.findByRole('dialog')
    expect(fail).toHaveTextContent(/may have taken this payout/)
    expect(fail).toHaveTextContent('pays the customer twice')
    expect(fail).not.toHaveTextContent(/cannot be paid right now/)
  })

  it('shows the facts the park recorded', () => {
    renderDetail({
      ...parked,
      park: {
        ...parked.park!,
        attempts: 33,
        checks: 40,
        returnReason: 'RETURNED_BY_BANK',
      },
    })
    const facts = section('Why it was parked')
    expect(facts).toHaveTextContent(/Tries to hand it over33/)
    expect(facts).toHaveTextContent(/Status checks40/)
    expect(facts).toHaveTextContent(
      /The bank saidSent back by the bank RETURNED_BY_BANK/
    )
  })
})

describe('TransferDetail: ways out the gate does not allow', () => {
  it('offers every way out to an admin on a parked transfer', () => {
    renderDetail(parked)
    for (const name of [/^Carry on/, /^Mark settled/, /^Mark failed/]) {
      expect(button(name)).toBeEnabled()
    }
    // Only the ways out the machine allows have a button
    expect(screen.queryByRole('button', { name: /^Mark returned/ })).toBeNull()
  })

  it('closes every way out on a transfer of the person looking, and says why once', () => {
    renderDetail({ ...parked, actions: allClosed('TRANSFER_OWN_CUSTOMER') })
    const message = TRANSFER_GATE_MESSAGES.TRANSFER_OWN_CUSTOMER
    for (const name of [/^Carry on/, /^Mark settled/, /^Mark failed/]) {
      expect(button(name)).toBeDisabled()
      expect(button(name)).toHaveAccessibleDescription(
        expect.stringContaining(message)
      )
    }
    expect(screen.getAllByText(message)).toHaveLength(1)
  })

  it('shows a reviewer no buttons, and the reason instead', () => {
    renderDetail(
      { ...parked, actions: allClosed('TRANSFER_RESOLVE_NOT_PERMITTED') },
      me(['ops_reviewer'])
    )
    expect(screen.queryByRole('button', { name: /^Carry on/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Mark failed/ })).toBeNull()
    expect(
      screen.getByText(TRANSFER_GATE_MESSAGES.TRANSFER_RESOLVE_NOT_PERMITTED)
    ).toBeVisible()
  })

  it('has no place for actions on a transfer that is not parked, and says why it ended', () => {
    renderDetail(failed)
    expect(screen.queryByRole('region', { name: 'What to do' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Mark/ })).toBeNull()
    expect(screen.getByText(/^Confirmed with the bank\./)).toHaveTextContent(
      / CONFIRMED_WITH_BANK$/
    )
  })
})

describe('TransferDetail: a resolve on an old copy', () => {
  it('loads the transfer again, says it was resolved meanwhile, and sends nothing more', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(
          409,
          'STALE_RECORD',
          'This changed since you loaded it. Reload and try again.'
        )
      )
      .mockResolvedValueOnce(json(failed))
    // The kill switch is on, so no code is asked for
    renderDetail(parked, me(['ops_admin'], false))

    await failWith('Confirmed with the bank')

    const notice = await screen.findByText(
      /This transfer was resolved while you were looking at it/
    )
    expect(notice).toHaveTextContent('There is nothing left to resolve.')
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(await post.clone().json()).toEqual({
      expectedVersion: 3,
      note: 'CONFIRMED_WITH_BANK',
      to: 'failed',
    })
    expect(sent()).toEqual([
      `POST /api/ops/v1/transfers/${TRANSFER_ID}/resolve`,
      `GET /api/ops/v1/transfers/${TRANSFER_ID}`,
    ])
    // The fresh copy is on screen, its buttons closed and why
    await waitFor(() => expect(button(/^Mark failed/)).toBeDisabled())
    expect(
      screen.getByText(TRANSFER_GATE_MESSAGES.TRANSFER_NOT_PARKED)
    ).toBeVisible()
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })

  it('asks the person to choose again when it is still parked', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json({ ...parked, version: 4 }))
    renderDetail(parked, me(['ops_admin'], false))

    await failWith('Confirmed with the bank')

    expect(
      await screen.findByText(/This changed while you were looking at it/)
    ).toBeVisible()
    expect(button(/^Mark failed/)).toBeEnabled()
  })
})

describe('TransferDetail: a resolve after one that was lost', () => {
  it('says that an earlier decision may have gone through, and what to do, and sends nothing more', async () => {
    const message = ledgerAheadMessage(['withdrawal.locked.reverted'])
    fetchMock
      .mockResolvedValueOnce(problem(409, 'LEDGER_AHEAD', message))
      .mockResolvedValueOnce(json(parked))
    renderDetail(parked, me(['ops_admin'], false))

    await failWith('Confirmed with the bank')

    expect(await screen.findByText(message)).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The screen is brought up to date, and the other decision is still open
    await waitFor(() =>
      expect(sent()).toEqual([
        `POST /api/ops/v1/transfers/${TRANSFER_ID}/resolve`,
        `GET /api/ops/v1/transfers/${TRANSFER_ID}`,
      ])
    )
    expect(button(/^Mark settled/)).toBeEnabled()
  })
})

describe('TransferDetail: the code for a way out', () => {
  const prompt = answersPrompts()

  it('is asked for this transfer and this way out, in words that say how much, whose and why', async () => {
    fetchMock
      .mockResolvedValueOnce(wantsCode('ops:transfer:resolve'))
      .mockImplementation(async () => json(failed))
    renderDetail(parked)
    await failWith('Confirmed with the bank')

    expect(
      await screen.findByText(
        'Failed. The money is back in the balance of the customer.'
      )
    ).toBeVisible()
    expect(prompt).toHaveBeenCalledExactlyOnceWith({
      scope: 'ops:transfer:resolve',
      request: {
        params: { transferId: TRANSFER_ID },
        body: {
          expectedVersion: parked.version,
          note: 'CONFIRMED_WITH_BANK',
          to: 'failed',
        },
      },
      approval: {
        title: 'Mark failed: withdrawal of $40.17',
        facts: [
          { label: 'Customer', value: 'Jordan Lee' },
          { label: 'Why', value: 'Confirmed with the bank' },
        ],
      },
    })
  })

  it('says that it only asks, when a second person has to agree', async () => {
    fetchMock
      .mockResolvedValueOnce(wantsCode('ops:transfer:resolve'))
      .mockImplementation(never)
    renderDetail({
      ...parked,
      exits: parked.exits.map((exit) => ({ ...exit, secondPerson: true })),
    })
    await failWith('Confirmed with the bank')
    await waitFor(() => expect(prompt).toHaveBeenCalled())
    expect(prompt.mock.calls[0][0].approval?.title).toBe(
      'Ask to mark failed: withdrawal of $40.17'
    )
  })
})

describe('TransferDetail: a resolve that goes through', () => {
  it('shows the transfer the server sent back, and what happened to the money', async () => {
    fetchMock.mockResolvedValueOnce(json(failed))
    renderDetail(parked, me(['ops_admin'], false))

    await failWith('Confirmed with the bank')

    expect(
      await screen.findByText(
        'Failed. The money is back in the balance of the customer.'
      )
    ).toBeVisible()
    expect(
      document
        .querySelector('h1')
        ?.parentElement?.querySelector('[data-status]')
    ).toHaveTextContent('Failed')
    for (const name of [/^Carry on/, /^Mark settled/, /^Mark failed/]) {
      expect(button(name)).toBeDisabled()
    }
    // The answer closed the button that had focus: the heading of the
    // actions takes it, so the answer next to the buttons is on screen
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'What to do' })).toHaveFocus()
    )
  })

  it('asks why before anything is sent, offering only the notes that fit', async () => {
    renderDetail(parked, me(['ops_admin'], false))
    await userEvent.click(button(/^Mark failed/))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(/give the money back/)
    await userEvent.click(
      within(dialog).getByRole('button', { name: /Mark failed/ })
    )
    expect(
      await within(dialog).findByText('Choose why it is resolved.')
    ).toBeVisible()
    expect(sent()).toEqual([])

    await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
    const options = (await screen.findAllByRole('option')).map(
      (option) => option.textContent
    )
    expect(options).toEqual([
      'Confirmed with the bank',
      'Confirmed with the provider',
      'The customer asked',
      'A duplicate of another transfer',
    ])
  })

  it("offers only the provider's word to fail a payout the provider may have taken", async () => {
    renderDetail(
      { ...parked, park: { ...parked.park!, providerMayHave: true } },
      me(['ops_admin'], false)
    )
    await userEvent.click(button(/^Mark failed/))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
    expect(
      (await screen.findAllByRole('option')).map((option) => option.textContent)
    ).toEqual(['Confirmed with the provider'])
  })
})
