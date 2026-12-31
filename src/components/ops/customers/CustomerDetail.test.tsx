import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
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
import { meQueryKey } from '~components/auth/use-me'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import type { Me } from '~lib/api/types'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'
import { rowsOf } from '~test/support/table-rows'

import { CustomerDetail } from './CustomerDetail'
import { customerQueryOptions, type OpsCustomer } from './customers-query'
import {
  conversion,
  CUSTOMER_ID,
  customerFor,
  NO_AUTHENTICATOR,
  order,
  outcomeFor,
  transfer,
} from './test-customer'

// It loads by itself, and has tests of its own
vi.mock('./LevelCard', () => ({
  LevelCard: ({ customerName }: { customerName: string }) => (
    <section aria-label="Limits">{customerName}</section>
  ),
}))

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})
// What the live region says, out of sight, is not on the page
configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

const prompt = vi.fn(async (): Promise<StepUpOutcome> => ({
  status: 'verified',
  grant: {
    scope: 'ops:customer:freeze',
    expiresAt: new Date(Date.now() + 300_000),
    singleUse: true,
  },
}))
let unregister = () => {}

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(never)
  prompt.mockClear()
  stepUpStore.clear()
  unregister = registerStepUpUi({ prompt })
})
afterEach(() => unregister())

const admin: Role[] = ['ops_admin']
const reviewer: Role[] = ['ops_reviewer']

function show(customer: OpsCustomer | null, roles: Role[] = admin) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const me: Me = {
    user: {
      id: 'user_morgan',
      name: 'Morgan Lee',
      email: 'morgan.lee@example.org',
      twoFactorEnabled: true,
    },
    roles,
    permissions: permissionsFor(roles),
    credentialKind: 'session',
    sessionExpiresAt: '2030-01-01T00:00:00.000Z',
    stepUpEnforced: true,
  }
  client.setQueryData(meQueryKey, me)
  if (customer) {
    client.setQueryData(customerQueryOptions(CUSTOMER_ID).queryKey, customer)
  }
  return render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <CustomerDetail customerId={CUSTOMER_ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

const card = (name: string) => screen.getByRole('region', { name })
const table = (name: string) => rowsOf(within(card(name)).getByRole('table'))
/** The pill beside the name. */
const status = () =>
  screen.getByRole('heading', { level: 1 }).nextElementSibling
const headings = () =>
  screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

describe('an account that is open', () => {
  it('is read in one order: what to do, the money, what is under way, who it is, and the past', () => {
    show(customerFor(admin))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Jordan Reyes$/
    )
    expect(screen.getByText('Active')).toBeVisible()
    expect(
      screen.getByText('They can deposit, withdraw, trade and convert.')
    ).toBeVisible()
    expect(headings()).toEqual([
      'Account',
      'Money',
      'Under way',
      'Customer',
      'Saved addresses',
      'Past activity',
      // Not Timeline: that they opened an account is among the facts
      'Audit trail',
    ])
    expect(card('Limits')).toHaveTextContent('Jordan Reyes')
  })

  it('says under the name what is closed to them, and why', () => {
    show(customerFor(admin, NO_AUTHENTICATOR))
    expect(
      screen.getByText(
        'They can deposit, trade and convert. They cannot withdraw: no authenticator app is set up.'
      )
    ).toBeVisible()
  })

  it('has the total as their own page has it, and what of each asset is not free', () => {
    show(customerFor(admin))
    expect(within(card('Money')).getByText('$1,384.50')).toBeInTheDocument()
    expect(table('Money')).toEqual([
      ['Asset', 'Available', 'Worth'],
      ['US dollar', '$1,010.79$204.00 set aside', '$1,214.79'],
      ['Nova Grid Power', '4 NOVA', '$169.71'],
      // Not the asset they have nothing of
    ])
    // A deposit that has not arrived is no money of theirs yet
    expect(card('Money')).not.toHaveTextContent('50.00')
  })

  it('has what is under way with what a freeze would do, and below it what has ended', () => {
    show(customerFor(admin))
    expect(table('Under way')).toEqual([
      ['What', 'State', 'What a freeze does'],
      [
        expect.stringMatching(/^Withdrawal of \$104\.00/),
        'Submitted',
        'The bank has it. It cannot be called back.',
      ],
      [
        expect.stringMatching(/^Withdrawal of \$103\.00/),
        'Submitting',
        'About to go to the bank. A freeze stops it.',
      ],
    ])
    // Transfers, orders and conversions in one list, the newest first
    expect(
      table('Past activity').map(([what, state]) => [what, state])
    ).toEqual([
      ['What', 'State'],
      ['Conversion of $250.00 to ACUSD', 'Confirmed'],
      ['Buy 4 NOVA', 'Filled'],
      ['Deposit of $101.00', 'Settled'],
    ])
    expect(
      screen.getByRole('link', { name: /^Withdrawal of \$103\.00/ })
    ).toHaveAttribute('href', `/ops/transfers/${transfer(3).id}`)
    expect(screen.getByRole('link', { name: 'Buy 4 NOVA' })).toHaveAttribute(
      'href',
      `/ops/orders/${order(2).id}`
    )
    expect(
      screen.getByRole('link', { name: 'Conversion of $250.00 to ACUSD' })
    ).toHaveAttribute('href', `/ops/conversions/${conversion(5).id}`)
  })

  it('leads to all of each kind there is something of', () => {
    const customer = customerFor(admin)
    show({ ...customer, latest: { ...customer.latest, orders: [] } })
    expect(
      screen.getByRole('link', { name: 'All their transfers' })
    ).toHaveAttribute('href', `/ops/transfers?view=all&customer=${CUSTOMER_ID}`)
    expect(
      screen.getByRole('link', { name: 'All their conversions' })
    ).toHaveAttribute('href', `/ops/conversions?view=all&id=${CUSTOMER_ID}`)
    expect(screen.queryByRole('link', { name: 'All their orders' })).toBeNull()
  })

  it('has no past for somebody who never moved anything, and says that nothing is under way', () => {
    show(
      customerFor(admin, {
        verifiedAt: null,
        application: null,
        addresses: [],
        money: {
          asOf: '2026-03-02T09:31:00.000Z',
          total: '0.00',
          positions: [],
        },
        underWay: { transfers: [], orders: [], conversions: [] },
        latest: { transfers: [], orders: [], conversions: [] },
      })
    )
    expect(card('Under way')).toHaveTextContent('Nothing is under way.')
    expect(within(card('Money')).getByText('$0.00')).toBeInTheDocument()
    expect(headings()).not.toContain('Past activity')
    expect(headings()).not.toContain('Saved addresses')
    expect(within(card('Customer')).getByText('Not verified')).toHaveClass(
      'bg-warning-10'
    )
  })

  it('has the facts to look up, and the way to how they were checked', () => {
    show(customerFor(admin))
    const facts = card('Customer')
    expect(facts).toHaveTextContent(/Emailjordan\.reyes@example\.org/)
    expect(facts).toHaveTextContent(/KindPersonIdentityVerifiedSecond factorOn/)
    expect(within(facts).getByTitle(CUSTOMER_ID)).toBeVisible()
    expect(
      within(facts).getByRole('link', { name: 'Open the identity review' })
    ).toHaveAttribute('href', expect.stringMatching(/^\/ops\/kyc\/0b9f8a52/))
    // When an address was added is what gives a stranger away
    expect(card('Saved addresses')).toHaveTextContent(
      /^Saved addressesNew wallet0x5eed\.\.\.0badAdded .+, usable from .+$/
    )
  })

  it('says that they are politically exposed, of nobody who did not say so', () => {
    const { application, ...customer } = customerFor(admin)
    const { unmount } = show({ ...customer, application })
    expect(screen.queryByText('Politically exposed')).toBeNull()
    unmount()
    show({
      ...customer,
      application: { ...application!, politicallyExposed: true },
    })
    expect(card('Customer')).toHaveTextContent(/Politically exposedYes/)
    expect(within(card('Customer')).getByText('Yes')).toHaveClass(
      'bg-warning-10'
    )
  })

  it('names the person who signs in for a business', () => {
    show(
      customerFor(admin, {
        kind: 'business',
        name: 'Example Freight GmbH',
        application: {
          type: 'kyb',
          id: transfer(1).id,
          state: 'approved',
          politicallyExposed: null,
        },
      })
    )
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Example Freight GmbH'
    )
    expect(card('Customer')).toHaveTextContent(
      /KindBusinessApplicantJordan Reyes/
    )
    expect(
      screen.getByRole('link', { name: 'Open the business review' })
    ).toHaveAttribute('href', `/ops/kyb/${transfer(1).id}`)
  })
})

describe('what cannot be read right now', () => {
  it('says that the ledger does not answer, and keeps the button', () => {
    show(customerFor(admin, { money: null }))
    expect(card('Money')).toHaveTextContent(
      /The ledger does not answer right now.+A freeze works without it\./
    )
    expect(screen.getByRole('button', { name: 'Freeze' })).toBeEnabled()
  })

  it('says that a price is missing, and never a total that is wrong', () => {
    const customer = customerFor(admin)
    const [dollars, shares] = customer.money!.positions
    show({
      ...customer,
      money: {
        ...customer.money!,
        total: null,
        positions: [dollars, { ...shares, price: null, value: null }],
      },
    })
    expect(card('Money')).toHaveTextContent('Not known right now')
    expect(table('Money').at(-1)).toEqual([
      'Nova Grid Power',
      '4 NOVA',
      'No price now',
    ])
  })

  it('never lets a part a role does not read look like nothing', () => {
    const customer = customerFor(admin)
    show({
      ...customer,
      underWay: { transfers: null, orders: [], conversions: null },
      latest: { transfers: null, orders: [], conversions: null },
      addresses: null,
    })
    expect(card('Under way')).toHaveTextContent(
      'Your role does not read transfers.'
    )
    expect(card('Under way')).toHaveTextContent(
      'Your role does not read conversions.'
    )
    expect(card('Under way')).not.toHaveTextContent('Nothing is under way.')
  })

  it('says that there is no such customer, as for the own account of the reader', async () => {
    fetchMock.mockImplementation(async () =>
      json(
        {
          type: 'about:blank',
          title: 'Not found',
          status: 404,
          code: 'NOT_FOUND',
          detail: 'There is no customer with this id.',
        },
        404
      )
    )
    show(null)
    expect(await screen.findByText('There is no such customer')).toBeVisible()
    expect(screen.getByRole('link', { name: 'All customers' })).toHaveAttribute(
      'href',
      '/ops/customers'
    )
  })
})

/** What the server answers: the page, the freeze, and the way back. */
function serve(
  after: OpsCustomer,
  write: (request: Request) => Response | Promise<Response>
) {
  const sent: { path: string; body: unknown; key: string | null }[] = []
  fetchMock.mockImplementation(async (input) => {
    const request = (input as Request).clone()
    if (request.method === 'GET') return json(after)
    sent.push({
      path: new URL(request.url).pathname,
      body: await request.json(),
      key: request.headers.get('idempotency-key'),
    })
    return write(request)
  })
  return sent
}

const problem = (status: number, code: string, rest: object = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...rest }, status)

/** Presses the action of the card, picks a reason and confirms. */
async function choose(name: string, reason: string) {
  await userEvent.click(within(card('Account')).getByRole('button', { name }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('combobox'))
  await userEvent.click(await screen.findByRole('option', { name: reason }))
  await userEvent.click(within(dialog).getByRole('button', { name }))
}

describe('freezing an account', () => {
  const frozen = customerFor(reviewer, { status: 'restricted', version: 8 })
  const answer = () =>
    json({ customer: frozen, sessionsEnded: 2, underWay: frozen.underWay })

  it('says before what stops and what is too late, and does nothing without a reason', async () => {
    const sent = serve(frozen, answer)
    show(customerFor(reviewer), reviewer)
    await userEvent.click(screen.getByRole('button', { name: 'Freeze' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Freeze the account of Jordan Reyes?',
    })
    expect(dialog).toHaveTextContent(
      'One thing under way stops. One has left and cannot be called back.'
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Freeze' })
    )
    expect(
      await within(dialog).findByText('Choose why it is frozen.')
    ).toBeVisible()
    expect(sent).toEqual([])
  })

  it('asks for a code that says whose account and why, sends it once more, and shows what became of each thing', async () => {
    let tries = 0
    const sent = serve(frozen, () => {
      tries += 1
      return tries === 1
        ? problem(403, 'STEP_UP_REQUIRED', { scope: 'ops:customer:freeze' })
        : answer()
    })
    show(customerFor(reviewer), reviewer)
    await choose('Freeze', 'The customer says it was not them')

    expect(
      await screen.findByText(/^Frozen\. Nothing leaves the account any more\./)
    ).toBeVisible()
    const body = { expectedVersion: 7, reason: 'TAKEOVER_REPORTED' }
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(prompt).toHaveBeenCalledWith({
      scope: 'ops:customer:freeze',
      // Good for this account, this version and this reason alone
      request: { params: { customerId: CUSTOMER_ID }, body },
      approval: {
        title: 'Freeze an account',
        facts: [
          { label: 'Customer', value: 'Jordan Reyes' },
          { label: 'Email', value: 'jordan.reyes@example.org' },
          { label: 'Why', value: 'The customer says it was not them' },
        ],
      },
    })
    // The same request both times
    const path = `/api/ops/v1/customers/${CUSTOMER_ID}/freeze`
    expect(sent.map((one) => [one.path, one.body])).toEqual([
      [path, body],
      [path, body],
    ])
    expect(sent[0].key).toBeTruthy()
    expect(sent[1].key).toBe(sent[0].key)

    // The page as the server has it now
    expect(status()).toHaveTextContent('Frozen')
    expect(table('Under way')[0]).toEqual([
      'What',
      'State',
      'What the freeze did',
    ])
    expect(card('Under way')).toHaveTextContent(
      'Not sent to the bank. It stops here.'
    )
    expect(headings()).toContain('Timeline')
    // The button that was pressed is closed, and focus is over the answer
    expect(screen.getByRole('button', { name: 'Freeze' })).toBeDisabled()
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Account' })).toHaveFocus()
    )
  })

  it('asks again while the broker has not answered, and then shows that it did', async () => {
    const open = order(6, { updatedAt: new Date().toISOString() })
    const waits = {
      ...frozen,
      underWay: {
        transfers: [],
        orders: [
          {
            order: open,
            freeze: {
              effect: 'stops' as const,
              note: 'The broker is asked to cancel it.',
              inForce: true,
            },
          },
        ],
        conversions: [],
      },
    }
    serve({ ...waits, underWay: { ...waits.underWay, orders: [] } }, answer)
    show(waits, reviewer)
    expect(card('Under way')).toHaveTextContent(
      'The broker is asked to cancel it.'
    )
    await waitFor(
      () =>
        expect(card('Under way')).toHaveTextContent('Nothing is under way.'),
      { timeout: 4_000 }
    )
  })

  it('says that somebody was faster, and shows the account as it is', async () => {
    serve(frozen, () =>
      problem(409, 'CUSTOMER_FROZEN', {
        detail: 'This account is frozen already.',
      })
    )
    show(customerFor(reviewer), reviewer)
    await choose('Freeze', 'The account may be misused')
    expect(
      await screen.findAllByText('This account is frozen already.')
    ).not.toHaveLength(0)
    await waitFor(() => expect(status()).toHaveTextContent('Frozen'))
  })

  it('gives a role that only reads the reason and no button', () => {
    const roles: Role[] = ['auditor']
    show(customerFor(roles), roles)
    expect(within(card('Account')).queryByRole('button')).toBeNull()
    expect(card('Account')).toHaveTextContent(
      'Your role can look at customers but cannot freeze an account.'
    )
  })

  it('has nothing to do with an account that is closed', () => {
    show(customerFor(admin, { status: 'closed' }))
    expect(screen.getByText('Closed')).toBeVisible()
    expect(headings()).not.toContain('Account')
  })
})

describe('letting a frozen account go on', () => {
  const frozen = customerFor(admin, { status: 'restricted' })
  const pending = {
    id: transfer(80).id,
    requestedBy: { id: 'user_morgan', name: 'Morgan Lee' },
    requestedAt: '2026-03-02T10:00:00.000Z',
    expiresAt: '2026-03-05T10:00:00.000Z',
  }

  it('is the one thing to do, and says that it takes two and sends nothing', () => {
    show(frozen)
    const account = card('Account')
    expect(
      within(account)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['Ask to unfreeze'])
    expect(account).toHaveTextContent(
      /Unfreezing takes two people: one asks, and someone else approves\. It sends nothing/
    )
  })

  it('only asks: nothing on the page says that it was done', async () => {
    const asked = {
      ...frozen,
      approval: { needed: true, because: null, pending },
    }
    const sent = serve(asked, () =>
      json({ customer: frozen, approvalId: pending.id }, 202)
    )
    show(frozen)
    await choose(
      'Ask to unfreeze',
      'We reached the customer and know it is them'
    )
    expect(
      await screen.findByText(
        'Asked. Nothing has changed yet: it waits for a second person to approve it.'
      )
    ).toBeVisible()
    expect(sent).toEqual([
      {
        path: `/api/ops/v1/customers/${CUSTOMER_ID}/unfreeze`,
        body: { expectedVersion: 7, reason: 'CUSTOMER_IDENTIFIED' },
        key: expect.any(String),
      },
    ])
    expect(status()).toHaveTextContent('Frozen')
    expect(
      screen.getByRole('button', { name: 'Ask to unfreeze' })
    ).toBeDisabled()
    expect(
      screen.getByRole('link', { name: 'Open the request' })
    ).toHaveAttribute('href', `/ops/approvals/${pending.id}`)
  })

  it('is closed to a reviewer, who may freeze and not ask', () => {
    show(customerFor(reviewer, { status: 'restricted' }), reviewer)
    expect(
      screen.getByRole('button', { name: 'Ask to unfreeze' })
    ).toBeDisabled()
    expect(
      screen.getByText('Only an admin can ask to unfreeze an account.')
    ).toBeVisible()
  })

  it('lists the payments that stopped, which wait for a decision of their own', () => {
    const parked = transfer(6, { state: 'parked', parkedFrom: 'submitting' })
    show({
      ...frozen,
      underWay: {
        transfers: [{ transfer: parked, freeze: outcomeFor(parked, true) }],
        orders: [],
        conversions: [],
      },
    })
    expect(table('Under way')[1]).toEqual([
      expect.stringMatching(/^Withdrawal of \$106\.00/),
      'Parked',
      'Nothing was sent. It waits for a person to decide.',
    ])
  })
})

describe('a customer who has neither the phone nor a backup code', () => {
  const NAME = 'Take the second factor away'

  it('an admin asks for it, says how they know them, and nothing is done yet', async () => {
    const customer = customerFor(admin)
    const sent = serve(customer, () =>
      json({ customer, approvalId: transfer(81).id }, 202)
    )
    show(customer)
    await userEvent.click(
      within(card('Customer')).getByRole('button', { name: NAME })
    )
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('This only asks.')
    await userEvent.click(within(dialog).getByRole('combobox'))
    await userEvent.click(
      await screen.findByRole('option', {
        name: 'We saw them and their document on a video call',
      })
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ask' }))
    expect(
      await within(card('Customer')).findByText(
        /^Asked\. Nothing has changed yet/
      )
    ).toBeVisible()
    expect(sent).toEqual([
      {
        path: `/api/ops/v1/customers/${CUSTOMER_ID}/second-factor/remove`,
        body: { expectedVersion: 7, checked: 'DOCUMENT_ON_VIDEO' },
        key: expect.any(String),
      },
    ])
  })

  it('is not there for one without a second factor, nor for a role that may not ask', () => {
    const { user } = customerFor(admin)
    const { unmount } = show(
      customerFor(admin, { user: { ...user, secondFactor: false } })
    )
    expect(screen.queryByRole('button', { name: NAME })).toBeNull()
    unmount()
    show(customerFor(reviewer), reviewer)
    expect(screen.queryByRole('button', { name: NAME })).toBeNull()
  })
})
