import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  configure,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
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
import { holdGateMessage } from '~domain/compliance/gate'
import {
  HOLD_REJECT_NOTE_LABELS,
  HOLD_RELEASE_NOTE_LABELS,
} from '~domain/compliance/holds'
import { meQueryKey } from '~components/auth/use-me'
import { opsOverviewQueryOptions } from '~components/ops/home/overview-query'
import type { Me } from '~lib/api/types'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'

import { detailRows } from './CheckFound'
import { HoldDetail } from './HoldDetail'
import {
  holdQueryOptions,
  type Hold,
  type HoldActionAnswer,
} from './holds-query'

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

const HOLD_ID = '0b9f8a52-4c11-4f7e-9d0a-2a7e5c1d3b64'
const allowed: HoldActionAnswer = { allowed: true }
const refused = (
  reason: 'HOLD_DECIDED' | 'HOLD_DECIDE_NOT_PERMITTED' | 'HOLD_OWN_CUSTOMER',
  state: Hold['state'] = 'open'
): HoldActionAnswer => ({
  allowed: false,
  reason,
  message: holdGateMessage(reason, state),
})

const openHold: Hold = {
  id: HOLD_ID,
  state: 'open',
  reason: 'SCREENING_PROVIDER_REVIEW',
  reasonLabel: 'Provider asked for a review',
  reasonMeaning:
    'The screening provider asked for a person to look at this movement.',
  subject: { type: 'transfer', id: 'b5d7c1e2-0000-4000-8000-000000000001' },
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  direction: 'out',
  asset: 'USD',
  amount: '250.66',
  counterparty: { kind: 'bank_account', reference: '****4321' },
  openedAt: '2026-03-02T09:00:00.000Z',
  decidedAt: null,
  version: 1,
  providerReference: 'mock_scr_1',
  details: { provider: { matched: 'magic_amount' } },
  declared: null,
  customer: {
    id: 'c0ffee00-0000-4000-8000-000000000001',
    userId: 'user_jordan',
    name: 'Jordan Lee',
    email: 'jordan.lee@example.org',
    businessName: null,
    status: 'active',
    verified: true,
  },
  decision: null,
  approval: { needed: false, because: null, pending: null },
  timeline: [
    {
      id: '1',
      state: 'open',
      at: '2026-03-02T09:00:00.000Z',
      title: 'Held for review',
      description: 'Provider asked for a review.',
      tone: 'attention',
    },
  ],
  actions: { release: allowed, reject: allowed },
  // A reviewer does not read the audit log
  auditTrail: null,
}

/** The same hold, decided by someone else while the screen was open. */
const decidedElsewhere: Hold = {
  ...openHold,
  state: 'rejected',
  decidedAt: '2026-03-02T09:05:00.000Z',
  version: 2,
  decision: {
    by: { id: 'user_morgan', name: 'Morgan Diaz' },
    at: '2026-03-02T09:05:00.000Z',
    note: 'OUTSIDE_POLICY',
    noteLabel: 'Outside what the policy allows',
  },
  actions: {
    release: refused('HOLD_DECIDED', 'rejected'),
    reject: refused('HOLD_DECIDED', 'rejected'),
  },
}

/** The same hold, released by the person looking. */
const released: Hold = {
  ...decidedElsewhere,
  state: 'released',
  decision: {
    by: { id: 'user_riley', name: 'Riley Chen' },
    at: '2026-03-02T09:05:00.000Z',
    note: 'KNOWN_COUNTERPARTY',
    noteLabel: 'Known counterparty',
  },
  actions: {
    release: refused('HOLD_DECIDED', 'released'),
    reject: refused('HOLD_DECIDED', 'released'),
  },
}

const me = (roles: Role[], stepUpEnforced = true): Me => ({
  user: {
    id: 'user_riley',
    name: 'Riley Chen',
    email: 'riley.chen@example.org',
    twoFactorEnabled: true,
  },
  roles,
  permissions: permissionsFor(roles),
  credentialKind: 'session',
  sessionExpiresAt: '2030-01-01T00:00:00.000Z',
  stepUpEnforced,
})

function renderDetail(hold: Hold, viewer: Me = me(['ops_reviewer'])) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)
  client.setQueryData(holdQueryOptions(HOLD_ID).queryKey, hold)
  // The home's counts, as if the person had opened it before
  client.setQueryData(opsOverviewQueryOptions().queryKey, {
    emergencyStop: { on: false, changedAt: null },
  })
  // As in the app: one live region around the screen, always mounted
  const rendered = render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <HoldDetail holdId={HOLD_ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
  return { ...rendered, client }
}

/** The one region the screen speaks through. */
const liveRegion = () =>
  document.querySelector<HTMLElement>('[data-slot="live-region"]')!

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

const releaseButton = () => screen.getByRole('button', { name: /^Release/ })
const rejectButton = () => screen.getByRole('button', { name: 'Reject' })

/** The requests the screen sent, as method and path. */
const sent = () =>
  fetchMock.mock.calls.map(([input]) => {
    const request = input as Request
    return `${request.method} ${new URL(request.url).pathname}`
  })

/** The bodies of the writes the screen sent, in order. */
const bodies = () =>
  Promise.all(
    fetchMock.mock.calls
      .map(([input]) => input as Request)
      .filter(({ method }) => method === 'POST')
      .map((request) => request.clone().json())
  )

/** Opens the dialog of an action and picks a reason, up to the last press. */
async function choose(
  action: 'Release' | 'Ask to release' | 'Reject',
  note: string
) {
  await userEvent.click(screen.getByRole('button', { name: action }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(
    within(dialog).getByRole('combobox', {
      name: action === 'Reject' ? /Why it is rejected/ : /Why it is released/,
    })
  )
  await userEvent.click(await screen.findByRole('option', { name: note }))
  return within(dialog).getByRole('button', { name: action })
}

const rejectWith = async (note: string) =>
  userEvent.click(await choose('Reject', note))
const releaseWith = async (note: string) =>
  userEvent.click(await choose('Release', note))

describe('HoldDetail: the snapshot', () => {
  it('shows the movement, the customer, what was found and the moves', () => {
    renderDetail(openHold)
    // What it is, how much and whose, with its state beside it
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Withdrawal of \$250\.66, Jordan Lee$/
    )
    expect(screen.getByText('Open')).toBeVisible()
    // In the title and in the card, as a link to the page of the customer
    for (const link of screen.getAllByRole('link', { name: 'Jordan Lee' })) {
      expect(link).toHaveAttribute(
        'href',
        `/ops/customers/${openHold.customer.id}`
      )
    }
    expect(
      screen.getByRole('link', { name: 'All their transfers' })
    ).toHaveAttribute(
      'href',
      `/ops/transfers?view=all&customer=${openHold.customer.id}`
    )
    expect(screen.getByRole('region', { name: 'Transfer' })).toHaveTextContent(
      /ToBank account\*\*\*\*4321/
    )
    expect(screen.getByText('mock_scr_1')).toBeVisible()
    expect(screen.getByRole('list')).toHaveTextContent('Held for review')
  })

  it('leads to the transfer it holds', () => {
    renderDetail(openHold)
    expect(
      screen.getByRole('link', { name: 'Open the transfer' })
    ).toHaveAttribute('href', `/ops/transfers/${openHold.subject.id}`)
    // Short to look at, whole to copy
    expect(screen.getByText('b5d7c1…0001')).toHaveAttribute(
      'title',
      openHold.subject.id
    )
  })

  it('says the reason in words, with its code small beside them', () => {
    renderDetail(openHold)
    const reason = screen.getByText('Reason').parentElement!
    expect(reason).toHaveTextContent('Provider asked for a review')
    expect(within(reason).getByText('SCREENING_PROVIDER_REVIEW')).toHaveClass(
      'text-caption'
    )
    // What the provider matched, in words and not as its code
    expect(
      screen.getByText('An amount the mock provider always holds')
    ).toBeVisible()
    expect(screen.queryByText('magic_amount')).toBeNull()
  })

  it('says the provider could not check, on a hold with no provider reference', () => {
    // The provider screens every movement, so a missing reference means
    // the check failed, never that a rule of the app held it instead
    renderDetail({
      ...openHold,
      reason: 'SCREENING_CHECK_FAILED',
      reasonLabel: 'Screening could not finish',
      providerReference: null,
      details: {
        rule: 'review_limit',
        limit: '10000.00',
        provider: { error: 'PROVIDER_INVALID_REQUEST' },
      },
    })
    expect(screen.getByText('The provider could not check it')).toBeVisible()
    expect(screen.queryByText(/a rule of the app/)).toBeNull()
  })
})

describe('HoldDetail: the audit trail', () => {
  it('puts the decision first, then what matters for it, then the past', () => {
    renderDetail(openHold)
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'Decision',
      'What the check found',
      'Customer',
      'Transfer',
      'Timeline',
      'Audit trail',
    ])
  })

  it('shows the trail to a role that reads the audit log', () => {
    renderDetail(
      {
        ...openHold,
        auditTrail: {
          entries: [
            {
              id: '7',
              at: '2026-03-02T09:00:00.000Z',
              actor: { type: 'system', id: null, name: null },
              action: 'compliance.hold.opened',
              severity: 'medium',
              trigger: 'system',
              requestId: null,
              changes: [
                { field: 'state', label: 'State', before: null, after: 'open' },
              ],
            },
          ],
          truncated: true,
        },
      },
      me(['auditor'])
    )
    const section = screen.getByRole('region', { name: 'Audit trail' })
    expect(
      within(section).getByRole('link', { name: 'Hold opened' })
    ).toHaveAttribute('href', '/ops/audit/7')
    expect(within(section).getByText(/by the system/)).toBeVisible()
    expect(within(section).getByText('Medium')).toBeVisible()
    expect(within(section).getByText(/Only the latest rows/)).toBeVisible()
  })

  it('says so when the role does not read the audit log', () => {
    renderDetail(openHold)
    const section = screen.getByRole('region', { name: 'Audit trail' })
    expect(
      within(section).getByText('Your role does not read the audit log.')
    ).toBeVisible()
  })
})

describe('detailRows', () => {
  it('writes a list of objects as nested labelled rows, one group per item', () => {
    const rows = detailRows({
      provider: {
        hits: [
          { list: 'Demo watch list', score: '0.91' },
          { list: 'Other list', score: '0.40' },
        ],
      },
    })
    expect(rows).toEqual([
      { label: 'Provider hits 1 list', text: 'Demo watch list' },
      { label: 'Provider hits 1 score', text: '0.91' },
      { label: 'Provider hits 2 list', text: 'Other list' },
      { label: 'Provider hits 2 score', text: '0.40' },
    ])
    expect(JSON.stringify(rows)).not.toContain('[object Object]')
  })

  it('still writes a list of plain values on one row', () => {
    expect(detailRows({ lists: ['Entry A', 'Entry B'] })).toEqual([
      { label: 'Lists', text: 'Entry A, Entry B' },
    ])
  })

  it('says a known rule in words, and leaves one it does not know as it is', () => {
    expect(detailRows({ rule: 'review_limit', limit: '10000.00' })).toEqual([
      { label: 'Rule', text: 'Over the review limit of its asset' },
      { label: 'Limit', text: '10000.00' },
    ])
    expect(detailRows({ rule: 'velocity_check' })).toEqual([
      { label: 'Rule', text: 'velocity_check' },
    ])
    expect(detailRows({ provider: { matched: 'magic_amount' } })).toEqual([
      {
        label: 'Matched',
        text: 'An amount the mock provider always holds',
      },
    ])
    expect(detailRows({ provider: { matched: 'something_new' } })).toEqual([
      { label: 'Matched', text: 'something_new' },
    ])
  })
})

describe('HoldDetail: what the provider said', () => {
  it('shows a list of objects from the provider as rows, never as [object Object]', () => {
    renderDetail({
      ...openHold,
      details: {
        rule: 'review_limit',
        provider: { hits: [{ list: 'Demo watch list', score: '0.91' }] },
      },
    })
    expect(screen.getByText('Over the review limit of its asset')).toBeVisible()
    expect(screen.queryByText('review_limit')).toBeNull()
    expect(screen.getByText('Provider hits 1 list')).toBeVisible()
    expect(screen.getByText('Demo watch list')).toBeVisible()
    expect(document.body.textContent).not.toContain('[object Object]')
  })

  it('shows nested details as labelled rows, never as raw JSON', () => {
    renderDetail({
      ...openHold,
      details: {
        provider: { matched: 'counterparty', listedAs: 'Entry C' },
        limit: '10000.00',
      },
    })
    expect(screen.getByText('Matched')).toBeVisible()
    expect(
      screen.getByText('The wallet or bank account on the other side')
    ).toBeVisible()
    expect(screen.getByText('On the list as')).toBeVisible()
    expect(screen.getByText('Entry C')).toBeVisible()
    expect(screen.getByText('Limit')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/[{}"]/)
  })
})

const watched: Hold = {
  ...openHold,
  reason: 'SCREENING_COUNTERPARTY_WATCHED',
  reasonLabel: 'Watched counterparty',
  counterparty: { kind: 'chain_address', reference: '0xbad0...0001' },
  details: {
    provider: {
      matched: 'counterparty',
      list: 'fraud_reports',
      listedAs: 'Example Giveaway',
    },
  },
  declared: {
    heldBy: 'provider',
    providerName: 'Harbor Demo Exchange',
    recipient: 'self',
    recipientName: null,
  },
}

describe('HoldDetail: a watch list match', () => {
  const TRUE_MATCH = /If the match is true, do not reject this hold/

  it('says above the buttons what to do with a true one, and leads to the account', () => {
    renderDetail(watched)
    const notice = screen.getByText(TRUE_MATCH)
    expect(notice).toHaveTextContent(
      'a rejection gives the money back to the customer. Leave it open, so the money stays locked.'
    )
    expect(
      notice.compareDocumentPosition(rejectButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      within(notice).getByRole('link', { name: "the customer's account" })
    ).toHaveAttribute('href', `/ops/customers/${watched.customer.id}`)
  })

  it('puts who is on the list next to whose wallet it is, as the customer said', () => {
    renderDetail(watched)
    expect(
      screen.getByRole('region', { name: 'What the check found' })
    ).toHaveTextContent(
      "ListFraud reportsOn the list asExample GiveawayDeclared asJordan Lee's own account at Harbor Demo Exchange"
    )
  })

  it('leaves the other side out when the customer never said whose it is', () => {
    renderDetail({ ...watched, declared: null })
    expect(screen.queryByText('Declared as')).toBeNull()
  })

  it.each([
    ['held for another reason', openHold],
    [
      'decided',
      {
        ...watched,
        state: 'rejected',
        decision: decidedElsewhere.decision,
        actions: decidedElsewhere.actions,
      } satisfies Hold,
    ],
  ])('says nothing of a true match on one that was %s', (_, hold) => {
    renderDetail(hold)
    expect(screen.queryByText(TRUE_MATCH)).toBeNull()
  })
})

describe('HoldDetail: whose wallet the money goes to', () => {
  const own = {
    heldBy: 'self_hosted',
    providerName: null,
    recipient: 'self',
    recipientName: null,
  } as const
  const provider = { ...own, heldBy: 'provider' } as const
  const other = { ...own, recipient: 'other' } as const

  it.each([
    ['their own wallet', own, "Jordan Lee's own wallet"],
    [
      'their account at a provider without a name',
      provider,
      "Jordan Lee's own account at another provider",
    ],
    [
      'the account of somebody named',
      {
        ...other,
        heldBy: 'provider',
        providerName: 'Harbor Demo Exchange',
        recipientName: 'Sam Rivers',
      } as const,
      "Sam Rivers' account at Harbor Demo Exchange",
    ],
    ['the wallet of somebody else', other, "Another person's wallet"],
  ])('says on any hold: %s', (_, declared, words) => {
    // Held by its amount: there is no list to compare it with
    renderDetail({ ...openHold, declared })
    expect(screen.getByRole('region', { name: 'Transfer' })).toHaveTextContent(
      `Declared as${words}Held since`
    )
    expect(screen.getAllByText('Declared as')).toHaveLength(1)
  })
})

describe('HoldDetail: at phone width', () => {
  // The test DOM has no layout, so this checks the classes that keep a
  // 320 px screen from scrolling sideways. The page was 412 px wide.
  it('breaks the reason code and the values that have no spaces', () => {
    renderDetail(watched)
    // Between its words, where a narrow screen needs a break: never
    // inside one (Code.tsx)
    const reason = screen.getByText('SCREENING_COUNTERPARTY_WATCHED')
    expect(reason).toHaveClass('[overflow-wrap:anywhere]')
    expect(reason).not.toHaveClass('break-all')
    expect(reason.querySelectorAll('wbr')).toHaveLength(2)
    for (const value of [
      'Example Giveaway',
      '0xbad0...0001',
      'jordan.lee@example.org',
    ]) {
      expect(screen.getByText(value).closest('dd')).toHaveClass(
        '[overflow-wrap:anywhere]'
      )
    }
  })
})

describe('HoldDetail: actions the gate does not allow', () => {
  it('offers both to a reviewer on an open hold', () => {
    renderDetail(openHold)
    expect(releaseButton()).toBeEnabled()
    expect(rejectButton()).toBeEnabled()
  })

  it.each(['released', 'rejected'] as const)(
    'says who decided on a hold that was %s, with nothing left to press',
    (state) => {
      renderDetail({ ...decidedElsewhere, state })
      const decision = screen.getByRole('region', { name: 'Decision' })
      expect(decision).toHaveTextContent(/Decided by/)
      expect(within(decision).queryByRole('button')).toBeNull()
    }
  )

  it('closes both on a hold about the account of the person looking', () => {
    renderDetail({
      ...openHold,
      actions: {
        release: refused('HOLD_OWN_CUSTOMER'),
        reject: refused('HOLD_OWN_CUSTOMER'),
      },
    })
    const message =
      'This hold is about your own account. Someone else in ops has to decide it.'
    expect(releaseButton()).toBeDisabled()
    expect(rejectButton()).toBeDisabled()
    expect(rejectButton()).toHaveAccessibleDescription(message)
  })

  it('shows an auditor no buttons, and the reason instead', () => {
    renderDetail(
      {
        ...openHold,
        actions: {
          release: refused('HOLD_DECIDE_NOT_PERMITTED'),
          reject: refused('HOLD_DECIDE_NOT_PERMITTED'),
        },
      },
      me(['auditor'])
    )
    expect(screen.queryByRole('button', { name: /^Release/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
    expect(
      screen.getByText('Your role can look at holds but cannot decide them.')
    ).toBeVisible()
  })
})

describe('HoldDetail: a write on an old copy', () => {
  it('loads the hold again, says it was decided meanwhile, and keeps the page', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(
          409,
          'STALE_RECORD',
          'This changed since you loaded it. Reload and try again.'
        )
      )
      .mockResolvedValueOnce(json(decidedElsewhere))
    renderDetail(openHold)

    await rejectWith('Suspected fraud')

    const notice = await screen.findByText(
      /This hold was rejected while you were looking at it/
    )
    // Nothing is left to decide, so the person is not asked to
    expect(notice).toHaveTextContent('There is nothing left to decide.')
    expect(notice).not.toHaveTextContent(/decide again/)
    // What was sent: the version the person saw, then a fresh read
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(await post.clone().json()).toEqual({
      expectedVersion: 1,
      note: 'SUSPECTED_FRAUD',
    })
    expect(sent()).toEqual([
      `POST /api/ops/v1/holds/${HOLD_ID}/reject`,
      `GET /api/ops/v1/holds/${HOLD_ID}`,
    ])
    // The fresh hold is on screen, with its buttons closed and why
    await waitFor(() => expect(rejectButton()).toBeDisabled())
    expect(screen.getByText('Morgan Diaz')).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    // Nothing was sent again by itself
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })

  it('does the same for a release, once the code is known', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json(decidedElsewhere))
    // The kill switch is on, so no code is asked for
    renderDetail(openHold, me(['ops_reviewer'], false))

    await releaseWith('Known counterparty')

    expect(
      await screen.findByText(
        /This hold was rejected while you were looking at it/
      )
    ).toBeVisible()
    expect(sent()).toEqual([
      `POST /api/ops/v1/holds/${HOLD_ID}/release`,
      `GET /api/ops/v1/holds/${HOLD_ID}`,
    ])
    await waitFor(() => expect(releaseButton()).toBeDisabled())
  })

  it('asks the person to decide again when the hold is still open', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      // Changed, and still waiting for a decision
      .mockResolvedValueOnce(json({ ...openHold, version: 2 }))
    renderDetail(openHold)

    await rejectWith('Suspected fraud')

    expect(
      await screen.findByText(
        'This changed while you were looking at it. The latest version is shown now. Check it, then decide again.'
      )
    ).toBeVisible()
    expect(rejectButton()).toBeEnabled()
  })
})

describe('HoldDetail: a business refusal', () => {
  it('shows the reason the server gave, and sends nothing again', async () => {
    const detail = 'This hold was released already. A hold is decided once.'
    fetchMock
      .mockResolvedValueOnce(problem(409, 'HOLD_DECIDED', detail))
      .mockResolvedValue(json(decidedElsewhere))
    renderDetail(openHold)

    await rejectWith('Outside what the policy allows')

    expect(await screen.findByText(detail)).toBeVisible()
    expect(liveRegion()).toHaveTextContent(detail)
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('HoldDetail: a decision that goes through', () => {
  it('shows the decided hold the server sent back', async () => {
    const declared = {
      heldBy: 'self_hosted',
      providerName: null,
      recipient: 'other',
      recipientName: 'Sam Rivers',
    } as const
    fetchMock.mockResolvedValueOnce(
      json({
        ...decidedElsewhere,
        // The answer of a write is kept, so it has no name of anyone
        declared: { ...declared, recipientName: null },
      })
    )
    renderDetail({ ...openHold, declared })

    await rejectWith('Outside what the policy allows')

    expect(
      await screen.findByText('Rejected. The money goes back to the customer.')
    ).toBeVisible()
    expect(rejectButton()).toBeDisabled()
    expect(screen.getByText("Sam Rivers' wallet")).toBeVisible()
  })

  it.each([
    ['Release', 'Choose why it is released.'],
    ['Reject', 'Choose why it is rejected.'],
  ])(
    'asks for a reason to %s before anything is sent',
    async (action, missing) => {
      renderDetail(openHold)
      await userEvent.click(screen.getByRole('button', { name: action }))
      const dialog = await screen.findByRole('dialog')
      await userEvent.click(
        within(dialog).getByRole('button', { name: action })
      )
      expect(await within(dialog).findByText(missing)).toBeVisible()
      expect(sent()).toEqual([])
    }
  )

  it('offers each decision its own reasons', async () => {
    renderDetail(openHold)
    const reasons = async (action: string) => {
      await userEvent.click(screen.getByRole('button', { name: action }))
      await userEvent.click(await screen.findByRole('combobox'))
      const options = await screen.findAllByRole('option')
      const texts = options.map((option) => option.textContent)
      await userEvent.keyboard('{Escape}{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      return texts
    }
    expect(await reasons('Release')).toEqual(
      Object.values(HOLD_RELEASE_NOTE_LABELS)
    )
    expect(await reasons('Reject')).toEqual(
      Object.values(HOLD_REJECT_NOTE_LABELS)
    )
  })

  it('sends the reason with the version that was looked at', async () => {
    fetchMock.mockImplementation(async () => json(released))
    renderDetail(openHold, me(['ops_reviewer'], false))
    await releaseWith('Known counterparty')
    expect(
      await screen.findByText(
        'Released. The transfer goes on to its next step.'
      )
    ).toBeVisible()
    expect(await bodies()).toEqual([
      { expectedVersion: 1, note: 'KNOWN_COUNTERPARTY' },
    ])
    // And the page says why from then on
    expect(screen.getByText('Why').parentElement).toHaveTextContent(
      'Known counterparty'
    )
  })
})

describe('HoldDetail: what a decision is about', () => {
  const describedBy = async (hold: Hold, action = 'Release') => {
    renderDetail(hold)
    await userEvent.click(screen.getByRole('button', { name: action }))
    const dialog = await screen.findByRole('dialog')
    return { title: dialog, text: dialog.textContent }
  }

  it('shows the amount, the customer and where the money goes', async () => {
    const { title, text } = await describedBy(openHold)
    expect(title).toHaveAccessibleName('Release $250.66?')
    expect(text).toContain('Customer: Jordan Lee')
    expect(text).toContain('To: Bank account ****4321')
    expect(text).toContain('The money can then leave the platform.')
  })

  it('shows a business by its name, and an amount with no symbol by its code', async () => {
    const { title, text } = await describedBy({
      ...openHold,
      asset: 'ACUSD',
      amount: '5000.00',
      counterparty: { kind: 'chain_address', reference: '0xbad0...0001' },
      customer: { ...openHold.customer, businessName: 'Acme Robotics Ltd' },
    })
    expect(title).toHaveAccessibleName('Release 5,000.00 ACUSD?')
    expect(text).toContain('Customer: Acme Robotics Ltd')
    expect(text).toContain('To: Address on chain 0xbad0...0001')
  })

  it('says a deposit comes from the account and goes to the balance', async () => {
    const { text } = await describedBy({ ...openHold, direction: 'in' })
    expect(text).toContain('From: Bank account ****4321')
    expect(text).toContain('To the balance of: Jordan Lee')
    expect(text).toContain('can then reach the balance of the customer.')
  })

  it('says the same above a rejection', async () => {
    const { title, text } = await describedBy(openHold, 'Reject')
    expect(title).toHaveAccessibleName('Reject $250.66?')
    expect(text).toContain('Customer: Jordan Lee')
  })
})

describe('HoldDetail: the code for a release', () => {
  const prompt = vi.fn(async (): Promise<StepUpOutcome> => ({
    status: 'verified',
    grant: {
      scope: 'ops:hold:release',
      expiresAt: new Date(Date.now() + 300_000),
      singleUse: true,
    },
  }))
  let unregister = () => {}
  beforeEach(() => {
    prompt.mockClear()
    stepUpStore.clear()
    unregister = registerStepUpUi({ prompt })
  })
  afterEach(() => unregister())

  it('is asked for this hold and this reason, in words that say both', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(
          {
            type: 'about:blank',
            title: 'Forbidden',
            status: 403,
            code: 'STEP_UP_REQUIRED',
            detail: 'Verify it is you.',
            scope: 'ops:hold:release',
          },
          403
        )
      )
      .mockImplementation(async () => json(released))
    renderDetail(openHold)
    await releaseWith('Checked with the customer')

    expect(
      await screen.findByText(
        'Released. The transfer goes on to its next step.'
      )
    ).toBeVisible()
    expect(prompt).toHaveBeenCalledTimes(1)
    const body = { expectedVersion: 1, note: 'CHECKED_WITH_CUSTOMER' }
    expect(prompt).toHaveBeenCalledWith({
      scope: 'ops:hold:release',
      request: { params: { holdId: HOLD_ID }, body },
      approval: {
        title: 'Release $250.66',
        facts: [
          { label: 'Customer', value: 'Jordan Lee' },
          { label: 'To', value: 'Bank account ****4321' },
          { label: 'Why', value: 'Checked with the customer' },
        ],
      },
    })
    // The very request that was turned away goes out again
    expect(await bodies()).toEqual([body, body])
  })
})

describe('HoldDetail: a release that needs a second person', () => {
  const needed: Hold = {
    ...openHold,
    approval: { needed: true, because: null, pending: null },
  }
  const asked: Hold = {
    ...openHold,
    approval: {
      needed: true,
      because: null,
      pending: {
        id: 'a9000000-0000-4000-8000-000000000001',
        requestedBy: { id: 'user_riley', name: 'Riley Chen' },
        expiresAt: '2026-03-05T09:05:00.000Z',
      },
    },
  }

  it('says Ask to release, and never says released', async () => {
    fetchMock.mockResolvedValueOnce(json(asked, 202))
    renderDetail(needed, me(['ops_reviewer'], false))
    expect(screen.getByText(/takes two people at this amount/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull()

    const confirm = await choose('Ask to release', 'False match')
    expect(screen.getByRole('dialog')).toHaveAccessibleName(
      'Ask to release $250.66?'
    )
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'This only asks. Nothing happens until someone else approves it.'
    )
    await userEvent.click(confirm)
    expect(
      await screen.findByText(/^Asked\. Nothing has changed/)
    ).toBeVisible()
    // The reason goes along, for the person who approves, and so does what
    // the page said: one person may be enough by the time it arrives
    expect(await bodies()).toEqual([
      { expectedVersion: 1, note: 'FALSE_MATCH', onlyAsk: true },
    ])
    expect(document.body).not.toHaveTextContent(/released/i)
    expect(
      screen.getByRole('button', { name: 'Ask to release' })
    ).toBeDisabled()
    expect(
      screen.getByRole('link', { name: 'Open the request' })
    ).toHaveAttribute(
      'href',
      '/ops/approvals/a9000000-0000-4000-8000-000000000001'
    )
    // A rejection sends nothing out, and stays open to one person
    expect(rejectButton()).toBeEnabled()
  })

  it('says why an amount that takes one person takes two', () => {
    const because =
      'You released or resolved $75.00 for this customer in the last 24 hours. With this it is $100.00, and from $100.00 on it takes two people.'
    renderDetail(
      { ...needed, approval: { ...needed.approval, because } },
      me(['ops_reviewer'], false)
    )
    expect(screen.getByText(because)).toBeVisible()
    expect(screen.queryByText(/at this amount/)).toBeNull()
  })

  it('lets one person release again once the setting is off', () => {
    renderDetail({ ...asked, approval: { ...asked.approval, needed: false } })
    expect(screen.getByRole('button', { name: 'Release' })).toBeEnabled()
    expect(
      screen.getByText(/Riley Chen asked for a second person/)
    ).toBeVisible()
  })
})

describe('HoldDetail: the home after a decision', () => {
  const homeIsStale = (client: QueryClient) =>
    client.getQueryState(opsOverviewQueryOptions().queryKey)?.isInvalidated

  it('marks the counts of the home to be asked for again after a release', async () => {
    fetchMock.mockImplementation(async () => json(released))
    const { client } = renderDetail(openHold, me(['ops_reviewer'], false))
    expect(homeIsStale(client)).toBe(false)

    await releaseWith('Known counterparty')

    expect(
      await screen.findByText(
        'Released. The transfer goes on to its next step.'
      )
    ).toBeVisible()
    expect(homeIsStale(client)).toBe(true)
  })

  it('does the same after a rejection', async () => {
    fetchMock.mockImplementation(async () => json(decidedElsewhere))
    const { client } = renderDetail(openHold)

    await rejectWith('Suspected fraud')

    expect(
      await screen.findByText('Rejected. The money goes back to the customer.')
    ).toBeVisible()
    expect(homeIsStale(client)).toBe(true)
  })
})

describe('HoldDetail: two clicks in one frame', () => {
  it('sends one release', async () => {
    // A fresh answer for every request: a body is read once
    fetchMock.mockImplementation(async () => json(released))
    // The kill switch is on, so the first press sends at once
    renderDetail(openHold, me(['ops_reviewer'], false))

    const confirm = await choose('Release', 'Known counterparty')
    // Both before React renders again, as two fast clicks are
    confirm.click()
    confirm.click()

    expect(
      await screen.findByText(
        'Released. The transfer goes on to its next step.'
      )
    ).toBeVisible()
    expect(sent()).toEqual([`POST /api/ops/v1/holds/${HOLD_ID}/release`])
  })

  it('sends one rejection', async () => {
    fetchMock.mockImplementation(async () => json(decidedElsewhere))
    renderDetail(openHold)
    const confirm = await choose('Reject', 'Suspected fraud')
    confirm.click()
    confirm.click()

    expect(
      await screen.findByText('Rejected. The money goes back to the customer.')
    ).toBeVisible()
    expect(sent()).toEqual([`POST /api/ops/v1/holds/${HOLD_ID}/reject`])
  })
})

describe('HoldDetail: what a person hears, and where focus goes', () => {
  // The heading of the decision, next to the buttons and their answer
  const heading = () => screen.getByRole('heading', { name: 'Decision' })

  it('says a release through the live region, and moves focus to the decision', async () => {
    fetchMock.mockImplementation(async () => json(released))
    renderDetail(openHold, me(['ops_reviewer'], false))

    await releaseWith('Known counterparty')

    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent(
        'Released. The transfer goes on to its next step.'
      )
    )
    // Release is closed now, and its dialog with it, so focus goes where
    // the person can go on
    await waitFor(() => expect(heading()).toHaveFocus())
    expect(
      screen.getByText('Released. The transfer goes on to its next step.')
    ).toBeVisible()
    // The notice on the page is not a status of its own, mounted with
    // its words: the region that was there all along says them
    expect(screen.getAllByRole('status')).toEqual([liveRegion()])
  })

  it('does the same for a rejection, once its dialog has closed', async () => {
    fetchMock.mockImplementation(async () => json(decidedElsewhere))
    renderDetail(openHold)

    await rejectWith('Suspected fraud')

    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent(
        'Rejected. The money goes back to the customer.'
      )
    )
    await waitFor(() => expect(heading()).toHaveFocus())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('moves focus to the decision when the hold was decided meanwhile', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json(decidedElsewhere))
    renderDetail(openHold)

    await rejectWith('Suspected fraud')

    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent(
        /This hold was rejected while you were looking at it/
      )
    )
    await waitFor(() => expect(heading()).toHaveFocus())
  })

  it('gives focus back to Reject when the hold changed and is still open', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json({ ...openHold, version: 2 }))
    renderDetail(openHold)

    await rejectWith('Suspected fraud')

    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent(/Check it, then decide again/)
    )
    await waitFor(() => expect(rejectButton()).toHaveFocus())
  })
})

describe('HoldDetail: a load that fails', () => {
  it('keeps a loaded hold on screen when loading it again fails', async () => {
    fetchMock.mockImplementation(async () =>
      problem(500, 'INTERNAL_ERROR', 'Something went wrong on our side.')
    )
    const { client } = renderDetail(openHold)

    await act(() =>
      client.refetchQueries({ queryKey: holdQueryOptions(HOLD_ID).queryKey })
    )

    expect(
      await screen.findByText(
        'This hold could not be loaded again. It is shown as it was when it last loaded.'
      )
    ).toBeVisible()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Withdrawal of $250.66'
    )
    expect(screen.queryByText('The hold did not load')).toBeNull()
  })
})
