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
import { meQueryKey } from '~components/auth/use-me'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'
import { fakeBrowser } from '~test/support/fake-navigation'
import { rowsOf } from '~test/support/table-rows'

import {
  travelRuleQueryOptions,
  type TravelRule,
  type TravelRuleSummary,
} from './travel-rule-query'
import { TravelRuleDetail } from './TravelRuleDetail'
import { TravelRuleQueue } from './TravelRuleQueue'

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

const ID = '0b9f8a52-4c11-4f7e-9d0a-000000000001'

const facts: Omit<TravelRuleSummary, 'customerName'> = {
  transferId: ID,
  state: 'in_review',
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  asset: 'ACUSD',
  amount: '75.000000',
  heldBy: 'provider',
  providerName: 'Lantern Demo Pay',
  recipient: 'self',
  reviewReason: 'NO_ANSWER',
  reviewLabel: 'The provider did not answer',
  reviewAt: '2026-03-02T09:00:00.000Z',
  createdAt: '2026-03-01T09:00:00.000Z',
  version: 3,
}

const summary: TravelRuleSummary = { ...facts, customerName: 'Tessa Vale' }

const allowed = { allowed: true } as const

const record: TravelRule = {
  ...facts,
  reviewMeaning: 'The provider has the details and did not answer in time.',
  address: '0x5eed...0001',
  thresholds: { exchangeFrom: '0.000000', controlFrom: '1000.000000' },
  assessment: { holderName: null, controlShown: true },
  method: null,
  methodLabel: null,
  declineReason: null,
  declineLabel: null,
  exchange: {
    key: `travel-rule:${ID}`,
    reference: 'mock_tr_1',
    answerDueAt: '2026-03-02T09:00:00.000Z',
    nextAttemptAt: null,
  },
  names: { status: 'shown', originator: 'Tessa Vale', recipient: 'Tessa Vale' },
  namesDeleteAfter: null,
  customer: {
    id: 'c0ffee00-0000-4000-8000-000000000001',
    kind: 'person',
    status: 'active',
    verified: true,
  },
  transferState: 'exchanging',
  decision: null,
  approveNotes: ['DATA_SENT_ANOTHER_WAY'],
  approval: { needed: false, because: null, pending: null },
  timeline: [
    {
      id: '1',
      state: 'recorded',
      at: '2026-03-01T09:00:00.000Z',
      title: 'Recorded with the send',
      tone: 'done',
    },
  ],
  actions: { approve: allowed, reject: allowed, ask_again: allowed },
  auditTrail: null,
}

const decidedAnswer = {
  allowed: false,
  reason: 'TRAVEL_RULE_NOT_IN_REVIEW',
  message: 'Only a record in review can be decided.',
} as const
const approved: TravelRule = {
  ...record,
  state: 'satisfied',
  version: 4,
  // As the answer to a write has it
  names: { status: 'left_out' },
  transferState: 'submitting',
  actions: {
    approve: decidedAnswer,
    reject: decidedAnswer,
    ask_again: decidedAnswer,
  },
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const prompt = vi.fn(async (): Promise<StepUpOutcome> => ({
  status: 'verified',
  grant: {
    scope: 'ops:travel-rule:approve',
    expiresAt: new Date(Date.now() + 600_000),
    singleUse: false,
  },
}))
let unregister: () => void = () => {}

beforeEach(() => {
  fakeBrowser.reset('/ops/travel-rule')
  fetchMock.mockReset()
  fetchMock.mockImplementation(() => new Promise(() => {}))
  prompt.mockClear()
  stepUpStore.clear()
  unregister = registerStepUpUi({ prompt })
})
afterEach(() => {
  unregister()
  fakeBrowser.restore()
})

function client(role: Role = 'ops_reviewer') {
  const made = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  made.setQueryData(meQueryKey, {
    user: {
      id: 'user_riley',
      name: 'Riley Chen',
      email: 'riley.chen@example.org',
      twoFactorEnabled: true,
    },
    roles: [role],
    permissions: permissionsFor([role]),
    credentialKind: 'session',
    sessionExpiresAt: '2026-03-03T10:00:00.000Z',
    stepUpEnforced: true,
  })
  return made
}

function renderDetail(shown: TravelRule, role?: Role) {
  const queries = client(role)
  queries.setQueryData(travelRuleQueryOptions(ID).queryKey, shown)
  render(
    <QueryClientProvider client={queries}>
      <LiveRegion>
        <TravelRuleDetail transferId={ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

const writes = () =>
  fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter((request) => request.method !== 'GET')

describe('TravelRuleDetail', () => {
  it('says how much and whose, why it waits, what was sent and the names', () => {
    renderDetail(record)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Travel Rule for .*ACUSD, Tessa Vale$/
    )
    expect(
      screen.getByText(/The provider did not answer\. The provider has/)
    ).toBeVisible()
    expect(
      screen.getByRole('button', {
        name: 'Copy the message reference mock_tr_1',
      })
    ).toBeVisible()
    const parties = screen.getByRole('region', {
      name: 'Who sends and who receives',
    })
    expect(within(parties).getAllByText('Tessa Vale')).toHaveLength(2)
    expect(
      screen.getByRole('link', { name: 'Open the transfer' })
    ).toHaveAttribute('href', `/ops/transfers/${ID}`)
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'Decision',
      'What was found',
      'Who sends and who receives',
      'Customer',
      'Transfer',
      'Timeline',
      'Audit trail',
    ])
  })

  it('names nobody to a role that does not read the names, in the title neither', () => {
    renderDetail({ ...record, names: { status: 'not_permitted' } })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Travel Rule for [\d.,]+ ACUSD$/
    )
    expect(document.body).not.toHaveTextContent('Tessa Vale')
    expect(
      screen.getByText(/Only a role that decides these records reads the names/)
    ).toBeVisible()
    // Whose it is stays to be looked up by id
    expect(screen.getByRole('region', { name: 'Customer' })).toHaveTextContent(
      /Customer id/
    )
  })

  it('asks how the duty was met and for a code, and keeps the names on screen', async () => {
    // The code is good for this record and this note only: the server
    // refuses the first try, and says so
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method !== 'POST'
        ? json({ ...approved, names: record.names })
        : writes().length === 1
          ? json(
              {
                type: 'about:blank',
                title: 'Forbidden',
                status: 403,
                code: 'STEP_UP_REQUIRED',
                scope: 'ops:travel-rule:approve',
              },
              403
            )
          : json(approved)
    )
    renderDetail(record)
    await userEvent.click(screen.getByRole('button', { name: /^Approve/ }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox'))
    // Only the notes that fit, and none for sending without it
    const options = await screen.findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      'The provider got the details another way',
    ])
    await userEvent.click(options[0])
    await userEvent.click(
      within(dialog).getByRole('button', { name: /^Approve/ })
    )
    const body = { expectedVersion: 3, note: 'DATA_SENT_ANOTHER_WAY' }
    await waitFor(() => expect(writes()).toHaveLength(2))
    expect(prompt).toHaveBeenCalledWith({
      scope: 'ops:travel-rule:approve',
      request: { params: { transferId: ID }, body },
      // What the code is good for: how much, whose, where to and why
      approval: {
        title: 'Approve the record for 75.00 ACUSD',
        facts: [
          { label: 'Customer', value: 'Tessa Vale' },
          { label: 'To', value: 'Lantern Demo Pay, 0x5eed...0001' },
          {
            label: 'How it was met',
            value: 'The provider got the details another way',
          },
        ],
      },
    })
    expect(await writes()[1].clone().json()).toEqual(body)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Approve/ })).toBeDisabled()
    )
    expect(
      within(
        screen.getByRole('region', { name: 'Who sends and who receives' })
      ).getAllByText('Tessa Vale')
    ).toHaveLength(2)
  })

  it('says what to do about a customer with no name, whose send cannot be approved', () => {
    const message =
      'It cannot be approved: there is no name to give a provider or to keep.'
    renderDetail({
      ...record,
      reviewReason: 'ORIGINATOR_NAME_MISSING',
      approveNotes: [],
      actions: {
        ...record.actions,
        approve: {
          allowed: false,
          reason: 'TRAVEL_RULE_CANNOT_APPROVE',
          message,
        },
      },
    })
    expect(screen.getByRole('button', { name: /^Approve/ })).toBeDisabled()
    expect(screen.getByText(message)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled()
  })

  it('asks again with no code and no dialog', async () => {
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST'
        ? json({ ...record, state: 'sent', version: 4 })
        : new Promise<Response>(() => {})
    )
    renderDetail(record)
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(new URL(writes()[0].url).pathname).toBe(
      `/api/ops/v1/travel-rule/${ID}/ask-again`
    )
    expect(prompt).not.toHaveBeenCalled()
  })

  it('shows an auditor no names and no buttons', () => {
    const answer = {
      allowed: false,
      reason: 'TRAVEL_RULE_DECIDE_NOT_PERMITTED',
      message:
        'Your role can look at Travel Rule records but cannot decide them.',
    } as const
    renderDetail(
      {
        ...record,
        names: { status: 'not_permitted' },
        actions: { approve: answer, reject: answer, ask_again: answer },
      },
      'auditor'
    )
    expect(
      screen.getByText(/Only a role that decides these records reads the names/)
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
  })

  it('says that the names were deleted', () => {
    renderDetail({ ...approved, names: { status: 'deleted' } })
    expect(screen.getByText(/The names were deleted/)).toBeVisible()
  })
})

describe('TravelRuleQueue', () => {
  it('keeps its rows while the next page loads', async () => {
    fetchMock.mockImplementationOnce(async () =>
      json({ records: [summary], nextCursor: 'page-2' })
    )
    render(
      <QueryClientProvider client={client()}>
        <TravelRuleQueue />
      </QueryClientProvider>
    )
    await screen.findByText('Tessa Vale')
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(screen.getByText('Tessa Vale')).toBeVisible()
  })

  it('lists what waits, and every record when asked', async () => {
    fetchMock.mockImplementation(async (input) => {
      const state = new URL((input as Request).url).searchParams.get('state')
      return json({
        records:
          state === 'in_review'
            ? [summary]
            : [
                {
                  ...summary,
                  state: 'cancelled',
                  reviewReason: null,
                  customerName: null,
                },
              ],
        nextCursor: null,
      })
    })
    render(
      <QueryClientProvider client={client()}>
        <TravelRuleQueue />
      </QueryClientProvider>
    )
    const row = await screen.findByText('The provider did not answer')
    expect(row).toBeVisible()
    expect(screen.getByText('Tessa Vale')).toBeVisible()
    expect(screen.getAllByRole('link')[0]).toHaveAttribute(
      'href',
      `/ops/travel-rule/${ID}`
    )

    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'All' }))
    expect(await screen.findByText('Lantern Demo Pay')).toBeVisible()
    // Without the name, as an auditor has it, the customer's id
    expect(screen.getByText('c0ffee…0001')).toBeVisible()
    expect(rowsOf(screen.getByRole('table'))[0]).toEqual([
      'Amount',
      'Customer',
      'Wallet',
      'State',
      'Made',
    ])
  })
})
