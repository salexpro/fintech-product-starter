import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { CUSTOMER_STATUSES } from '~domain/customers/customer'
import {
  ACTIONS,
  capabilitiesFor,
  INELIGIBLE_REASON_COPY,
  INELIGIBLE_REASONS,
  type Capabilities,
  type EligibilityFacts,
} from '~domain/eligibility/capabilities'

import { ActionGate } from './ActionGate'
import {
  CAPABILITY_UNKNOWN_MESSAGE,
  capabilitiesQueryKey,
  useCapability,
} from './use-capabilities'

// The gate reads the cache. Nothing here may reach the network.
vi.stubGlobal(
  'fetch',
  vi.fn(() => new Promise(() => {}))
)

const verifiedAt = new Date('2026-03-01T10:00:00.000Z')

const ready: EligibilityFacts = {
  customer: { status: 'active', verifiedAt },
  secondFactor: true,
}

function clientWith(capabilities?: Capabilities) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (capabilities) {
    client.setQueryData(capabilitiesQueryKey, { capabilities })
  }
  return client
}

const wrap = (client: QueryClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }

function renderGate(children: ReactNode, facts?: EligibilityFacts) {
  return render(children, {
    wrapper: wrap(clientWith(facts && capabilitiesFor(facts))),
  })
}

describe('ActionGate', () => {
  it('shows its children as they are when the action is open', () => {
    renderGate(
      <ActionGate action="withdraw">
        <button>Withdraw</button>
      </ActionGate>,
      ready
    )
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeEnabled()
    expect(screen.queryByText(/./, { selector: 'p' })).toBeNull()
  })

  it('shows them disabled, with the reason, when it is not', () => {
    renderGate(
      <ActionGate action="withdraw">
        <button>Withdraw</button>
      </ActionGate>,
      { ...ready, secondFactor: false }
    )
    const button = screen.getByRole('button', { name: 'Withdraw' })
    expect(button).toBeVisible()
    expect(button).toBeDisabled()
    expect(
      screen.getByText(INELIGIBLE_REASON_COPY.SECOND_FACTOR_REQUIRED)
    ).toBeVisible()
  })

  it('ties the reason to the controls it explains', () => {
    renderGate(
      <ActionGate action="deposit">
        <button>Deposit</button>
      </ActionGate>,
      { customer: { status: 'active', verifiedAt: null }, secondFactor: true }
    )
    expect(screen.getByRole('group')).toHaveAccessibleDescription(
      INELIGIBLE_REASON_COPY.IDENTITY_NOT_VERIFIED
    )
  })

  it('disables every button and field inside, not only the first', () => {
    renderGate(
      <ActionGate action="convert">
        <label>
          Amount
          <input name="amount" />
        </label>
        <button type="submit">Convert</button>
        <button type="button">Use the full balance</button>
      </ActionGate>,
      { customer: { status: 'restricted', verifiedAt }, secondFactor: true }
    )
    expect(screen.getByRole('textbox', { name: 'Amount' })).toBeDisabled()
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
  })

  it.each(INELIGIBLE_REASONS)('has a sentence for %s', (reason) => {
    const facts: Record<typeof reason, EligibilityFacts> = {
      CUSTOMER_REQUIRED: { customer: null, secondFactor: true },
      ACCOUNT_CLOSED: {
        customer: { status: 'closed', verifiedAt },
        secondFactor: true,
      },
      ACCOUNT_RESTRICTED: {
        customer: { status: 'restricted', verifiedAt },
        secondFactor: true,
      },
      IDENTITY_NOT_VERIFIED: {
        customer: { status: 'active', verifiedAt: null },
        secondFactor: true,
      },
      SECOND_FACTOR_REQUIRED: { ...ready, secondFactor: false },
    }
    const { container } = renderGate(
      <ActionGate action="withdraw">
        <button>Withdraw</button>
      </ActionGate>,
      facts[reason]
    )
    expect(screen.getByText(INELIGIBLE_REASON_COPY[reason])).toBeVisible()
    expect(container.firstElementChild).toHaveAttribute('data-reason', reason)
  })

  it('fails closed while the answer is not known, and says nothing yet', () => {
    renderGate(
      <ActionGate action="trade">
        <button>Buy</button>
      </ActionGate>
    )
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled()
    expect(screen.getByRole('group')).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText(/./, { selector: 'p' })).toBeNull()
  })

  it('fails closed when the answer could not be loaded, and says so', async () => {
    // This once the request goes out, and the network is down
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))

    renderGate(
      <ActionGate action="trade">
        <button>Buy</button>
      </ActionGate>
    )

    expect(await screen.findByText(CAPABILITY_UNKNOWN_MESSAGE)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled()
    expect(screen.getByRole('group')).not.toHaveAttribute('aria-busy')
  })

  it('keeps the reason to itself when the caller places it', () => {
    renderGate(
      <ActionGate action="withdraw" hint="none">
        <button>Withdraw</button>
      </ActionGate>,
      { ...ready, secondFactor: false }
    )
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeDisabled()
    expect(
      screen.queryByText(INELIGIBLE_REASON_COPY.SECOND_FACTOR_REQUIRED)
    ).toBeNull()
  })

  it('keeps the same wrapper in both states, so the layout does not jump', () => {
    const open = renderGate(
      <ActionGate action="deposit" className="w-full">
        <button>Deposit</button>
      </ActionGate>,
      ready
    )
    const shape = (root: Element | null) => [
      root?.tagName,
      root?.className,
      root?.firstElementChild?.tagName,
    ]
    const whenOpen = shape(open.container.firstElementChild)
    open.unmount()

    const closed = renderGate(
      <ActionGate action="deposit" className="w-full">
        <button>Deposit</button>
      </ActionGate>,
      { customer: null, secondFactor: true }
    )
    expect(shape(closed.container.firstElementChild)).toEqual(whenOpen)
    expect(whenOpen).toEqual([
      'DIV',
      expect.stringContaining('w-full'),
      'FIELDSET',
    ])
  })

  const cases = [
    ['no customer record', null] as const,
    ...CUSTOMER_STATUSES.flatMap((status) => [
      [`${status}, verified`, { status, verifiedAt }] as const,
      [`${status}, not verified`, { status, verifiedAt: null }] as const,
    ]),
  ].flatMap(([name, customer]) =>
    [true, false].flatMap((secondFactor) =>
      ACTIONS.map(
        (action) =>
          [action, name, secondFactor ? 'with' : 'without', customer] as const
      )
    )
  )

  it.each(cases)(
    'agrees with the rules for %s, %s, %s a second factor',
    (action, _name, factor, customer) => {
      const facts = { customer, secondFactor: factor === 'with' }
      renderGate(
        <ActionGate action={action}>
          <button>Go</button>
        </ActionGate>,
        facts
      )
      const capability = capabilitiesFor(facts)[action]
      const button = screen.getByRole('button', { name: 'Go' })
      if (capability.allowed) expect(button).toBeEnabled()
      else {
        expect(button).toBeDisabled()
        expect(
          screen.getByText(INELIGIBLE_REASON_COPY[capability.reason])
        ).toBeVisible()
      }
    }
  )
})

describe('useCapability', () => {
  const stateOf = (action: 'withdraw' | 'deposit', facts?: EligibilityFacts) =>
    renderHook(() => useCapability(action), {
      wrapper: wrap(clientWith(facts && capabilitiesFor(facts))),
    }).result.current

  it('says an open action is allowed, with nothing to explain', () => {
    expect(stateOf('withdraw', ready)).toEqual({
      allowed: true,
      pending: false,
      reason: null,
      message: null,
    })
  })

  it('gives the reason as a code and as a sentence', () => {
    expect(stateOf('withdraw', { ...ready, secondFactor: false })).toEqual({
      allowed: false,
      pending: false,
      reason: 'SECOND_FACTOR_REQUIRED',
      message: INELIGIBLE_REASON_COPY.SECOND_FACTOR_REQUIRED,
    })
  })

  it('is not allowed, and pending, before the answer arrives', () => {
    expect(stateOf('deposit')).toEqual({
      allowed: false,
      pending: true,
      reason: null,
      message: null,
    })
  })
})
