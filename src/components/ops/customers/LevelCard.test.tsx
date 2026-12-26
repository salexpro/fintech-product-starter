import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { configure, render, screen, within } from '@testing-library/react'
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

import { LiveRegion } from '@acme/ui'
import { meQueryKey } from '~components/auth/use-me'
import { limitsBody } from '~components/limits/test-helpers'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { levelGate } from '~domain/limits/level-gate'
import type { LimitLevel } from '~domain/limits/levels'
import type { Me } from '~lib/api/types'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'

import { customerQueryOptions } from './customers-query'
import { LevelCard } from './LevelCard'
import { customerLimitsQueryOptions, type CustomerLimits } from './limits-query'
import { customerFor } from './test-customer'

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
    scope: 'ops:limits:change',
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

const CUSTOMER_ID = '5d0c7a1e-2b3f-4a86-9c57-1f0e8d7b6a42'

/** A customer as this person is shown them, with the gate of the server. */
function limitsFor(
  roles: Role[],
  level: LimitLevel = 'standard',
  patch: Partial<CustomerLimits> = {}
): CustomerLimits {
  return {
    ...limitsBody({ level }),
    customerId: CUSTOMER_ID,
    set: null,
    actions: levelGate({
      level,
      permissions: permissionsFor(roles),
      actorId: 'user_morgan',
      customerUserId: 'user_jordan',
    }),
    approval: { needed: false, because: null, pending: null },
    version: 0,
    ...patch,
  }
}

const admin: Role[] = ['ops_admin']

function renderCard(
  limits: CustomerLimits | null,
  {
    roles = admin,
    stepUpEnforced = false,
    around = null,
  }: { roles?: Role[]; stepUpEnforced?: boolean; around?: ReactNode } = {}
) {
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
    stepUpEnforced,
  }
  client.setQueryData(meQueryKey, me)
  if (limits) {
    client.setQueryData(
      customerLimitsQueryOptions(CUSTOMER_ID).queryKey,
      limits
    )
  }
  return render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        {around}
        <LevelCard customerId={CUSTOMER_ID} customerName="Jordan Reyes" />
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

const writes = () =>
  fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter(({ method }) => method === 'POST')

const button = (name: string) => screen.getByRole('button', { name })

/** Opens the dialog of a level, picks a reason and confirms. */
async function choose(name: string, reason: string) {
  await userEvent.click(button(name))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('combobox'))
  await userEvent.click(await screen.findByRole('option', { name: reason }))
  await userEvent.click(within(dialog).getByRole('button', { name }))
}

describe('what the card shows', () => {
  it('has the level, who set it and why, and how far each limit is used', () => {
    const limits = limitsFor(admin, 'raised', {
      set: {
        level: 'raised',
        noteLabel: 'Income or funds confirmed',
        by: { id: 'user_avery', name: 'Avery Hart' },
        at: '2026-03-02T10:00:00.000Z',
      },
      held: { amount: '1250.00', clearAt: '2026-03-07T10:00:00.000Z', days: 5 },
      unsettled: { amount: '300.00', settlesAt: '2026-03-06T14:00:00.000Z' },
    })
    limits.withdrawal.day = { limit: '50000.00', used: '12500.00' }
    renderCard(limits)
    expect(screen.getByRole('region', { name: 'Limits' })).toBeVisible()
    expect(screen.getByText('Raised')).toBeVisible()
    expect(
      screen.getByText(
        /^Set by Avery Hart on .+\. Income or funds confirmed\.$/
      )
    ).toBeVisible()
    expect(screen.getByText('$12,500.00 of $50,000.00')).toBeVisible()
    for (const label of ['Sent in 30 days', 'Deposited in 24 hours']) {
      expect(screen.getByText(label)).toBeVisible()
    }
    expect(
      screen.getByText(/^\$1,250\.00 of deposits cannot all leave before /)
    ).toBeVisible()
    expect(
      screen.getByText(
        /^\$300\.00 from sales of shares cannot all leave before /
      )
    ).toBeVisible()
  })

  it('says when time decides, and what comes next', () => {
    const { unmount } = renderCard(
      limitsFor(admin, 'new', {
        nextLevel: { level: 'standard', at: '2026-03-20T10:00:00.000Z' },
      })
    )
    expect(screen.getByText(/^A new customer\. Standard from /)).toBeVisible()
    unmount()
    renderCard(limitsFor(admin))
    expect(
      screen.getByText(
        'No longer a new customer. Nobody has changed the level.'
      )
    ).toBeVisible()
  })

  it('gives a person who may only read the numbers and no button', () => {
    const roles: Role[] = ['auditor']
    renderCard(limitsFor(roles), { roles })
    expect(screen.getByText('$0.00 of $10,000.00')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    expect(
      screen.getByText('Your role can look at limits but cannot change them.')
    ).toBeVisible()
  })

  it('says that it did not load, and tries again', async () => {
    const problem = {
      type: 'about:blank',
      title: 'Not found',
      status: 404,
      code: 'NOT_FOUND',
      detail: 'There is no customer with this id.',
    }
    fetchMock.mockImplementation(async () => json(problem, 404))
    renderCard(null)
    expect(await screen.findByText('The limits did not load')).toBeVisible()
    expect(screen.getByText(problem.detail)).toBeVisible()
    fetchMock.mockImplementation(async () => json(limitsFor(admin)))
    await userEvent.click(screen.getByRole('button', { name: /again/i }))
    expect(await screen.findByText('Standard')).toBeVisible()
  })
})

describe('changing the level', () => {
  it('asks why and for a code, sends it once, and shows what the server says', async () => {
    const after = limitsFor(admin, 'new', {
      set: {
        level: 'new',
        noteLabel: 'Unusual activity',
        by: { id: 'user_morgan', name: 'Morgan Lee' },
        at: '2026-03-02T10:00:00.000Z',
      },
      version: 4,
    })
    const challenge = {
      type: 'about:blank',
      title: 'Forbidden',
      status: 403,
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:limits:change',
    }
    // The server turns it away first, and the code is asked for this request
    fetchMock
      .mockResolvedValueOnce(json(challenge, 403))
      .mockImplementation(async () => json(after))
    renderCard(limitsFor(admin, 'standard', { version: 3 }), {
      stepUpEnforced: true,
    })
    await userEvent.click(button('Set to New'))
    const dialog = await screen.findByRole('dialog', { name: 'Set to New?' })
    expect(dialog).toHaveTextContent(
      'Up to $2,000.00 may leave in 24 hours and $10,000.00 in 30 days, and up to $5,000.00 and $20,000.00 may come in. It counts from the next deposit or withdrawal on.'
    )
    // Nothing goes out without a reason
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Set to New' })
    )
    expect(
      await within(dialog).findByText('Choose why the level changes.')
    ).toBeVisible()
    expect(writes()).toEqual([])

    await userEvent.click(within(dialog).getByRole('combobox'))
    await userEvent.click(
      await screen.findByRole('option', { name: 'Unusual activity' })
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Set to New' })
    )
    expect(await screen.findByText('Set to New.')).toBeVisible()
    const body = { to: 'new', note: 'UNUSUAL_ACTIVITY', expectedVersion: 3 }
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(prompt).toHaveBeenCalledWith({
      scope: 'ops:limits:change',
      request: { params: { customerId: CUSTOMER_ID }, body },
      approval: {
        title: 'Set to New',
        facts: [
          { label: 'Customer', value: 'Jordan Reyes' },
          { label: 'Why', value: 'Unusual activity' },
        ],
      },
    })
    // The very request that was turned away goes out again
    const sent = writes()
    expect(sent).toHaveLength(2)
    expect(
      new Set(sent.map(({ headers }) => headers.get('idempotency-key'))).size
    ).toBe(1)
    for (const request of sent) {
      expect(new URL(request.url).pathname).toBe(
        `/api/ops/v1/customers/${CUSTOMER_ID}/level`
      )
      expect(await request.json()).toEqual(body)
    }
    expect(screen.getByText(/^Set by Morgan Lee on /)).toBeVisible()
    expect(button('Set to New')).toBeDisabled()
  })

  it('has the page around it read again, which shows the change in its trail', async () => {
    const pages = () =>
      fetchMock.mock.calls.filter(([input]) =>
        (input as Request).url.endsWith(`/customers/${CUSTOMER_ID}`)
      ).length
    function Page() {
      const { data } = useQuery(customerQueryOptions(CUSTOMER_ID))
      return <h1>{data?.name}</h1>
    }
    fetchMock.mockImplementation(async (input) =>
      json(
        (input as Request).method === 'POST'
          ? limitsFor(admin, 'new', { version: 4 })
          : customerFor(admin)
      )
    )
    renderCard(limitsFor(admin, 'standard', { version: 3 }), {
      around: <Page />,
    })
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Jordan Reyes' })
    ).toBeVisible()
    expect(pages()).toBe(1)

    await userEvent.click(button('Set to New'))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox'))
    await userEvent.click(
      await screen.findByRole('option', { name: 'Unusual activity' })
    )
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Set to New' })
    )
    expect(await screen.findByText('Set to New.')).toBeVisible()
    expect(pages()).toBe(2)
  })

  it('closes the level they are on, and offers only reasons that fit', async () => {
    renderCard(limitsFor(admin))
    expect(button('Set to Standard')).toBeDisabled()
    expect(button('Set to Standard')).toHaveAccessibleDescription(
      /^This customer is on the level Standard already\./
    )
    await userEvent.click(button('Set to Raised'))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('combobox'))
    const options = await screen.findAllByRole('option')
    // That the customer asked is no reason to let more through
    expect(options.map(({ textContent }) => textContent)).toEqual([
      'Income or funds confirmed',
      'A long history without problems',
    ])
  })

  it('asks for a second person for the highest level, and never says it is set', async () => {
    const approval = { needed: true, because: null, pending: null }
    const asked = limitsFor(admin, 'standard', {
      approval: {
        ...approval,
        pending: {
          id: 'a9000000-0000-4000-8000-000000000001',
          requestedBy: { id: 'user_morgan', name: 'Morgan Lee' },
          expiresAt: '2026-03-05T09:05:00.000Z',
        },
      },
    })
    fetchMock.mockImplementation(async () => json(asked, 202))
    renderCard(limitsFor(admin, 'standard', { approval }))
    expect(
      screen.getByText(
        'Raised takes two people: one asks, and someone else approves.'
      )
    ).toBeVisible()
    // The other way takes one, as before
    expect(button('Set to New')).toBeEnabled()

    await choose('Ask for Raised', 'Income or funds confirmed')
    expect(
      await screen.findByText(/^Asked\. Nothing has changed/)
    ).toBeVisible()
    expect(screen.queryByText('Set to Raised.')).toBeNull()
    expect(screen.getByText('Standard')).toBeVisible()
    expect(button('Ask for Raised')).toBeDisabled()
    expect(
      screen.getByRole('link', { name: 'Open the request' })
    ).toHaveAttribute(
      'href',
      '/ops/approvals/a9000000-0000-4000-8000-000000000001'
    )
  })
})
