import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { balancesQueryKey } from '~components/balances/balances-query'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { DemoCapsProvider } from '~components/demo/demo-caps'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'

import userEvent from '@testing-library/user-event'

import { limitsBody, withdrawalRoom } from '~components/limits/test-helpers'

import {
  destination,
  everyAction,
  fillTransfer,
  json,
  problem,
  renderWith,
  seedDestinations,
  seededClient,
  transfer,
} from './test-helpers'
import { WithdrawForm } from './WithdrawForm'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

const verified = (): StepUpOutcome => ({
  status: 'verified',
  grant: {
    scope: 'withdrawal:create',
    expiresAt: new Date(Date.now() + 300_000),
    singleUse: true,
  },
})

const prompt = vi.fn(async (): Promise<StepUpOutcome> => verified())
let unregister: () => void = () => {}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
  prompt.mockReset()
  prompt.mockImplementation(async () => verified())
  stepUpStore.clear()
  unregister = registerStepUpUi({ prompt })
})

afterEach(() => unregister())

const withdrawals = () =>
  fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter((request) => request.method === 'POST')

const submit = () => screen.getByRole('button', { name: /^(Withdraw|Send)/ })

const created = (patch = {}) =>
  json({ transfer: transfer({ kind: 'withdrawal', ...patch }) }, 201)

describe('WithdrawForm', () => {
  it('shows what the customer can spend, from the balances the server sent', () => {
    renderWith(
      <WithdrawForm onCreated={vi.fn()} />,
      seededClient({ available: '379.50' })
    )
    expect(screen.getByText(/379\.50/)).toBeInTheDocument()
  })

  it('says the limits of one withdrawal before any is broken', async () => {
    renderWith(<WithdrawForm onCreated={vi.fn()} />, seededClient())
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /From \$1\.00 to \$10,000\.00 per withdrawal\./
    )
    await userEvent.click(screen.getByRole('radio', { name: /To an address/ }))
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /From 1\.00 ACUSD to 10,000\.00 ACUSD per withdrawal\./
    )
  })

  it('says the demo caps in place of the product limits in demo mode', async () => {
    renderWith(
      <DemoCapsProvider on>
        <WithdrawForm onCreated={vi.fn()} />
      </DemoCapsProvider>,
      seededClient()
    )
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /From \$1\.00 to \$2,000\.00 per withdrawal in the demo\./
    )
    await userEvent.click(screen.getByRole('radio', { name: /To an address/ }))
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /From 1\.00 ACUSD to 2,000\.00 ACUSD per withdrawal in the demo\./
    )
  })

  it('names one largest amount in demo mode: the cap, for dollars and for ACUSD', async () => {
    renderWith(
      <DemoCapsProvider on>
        <WithdrawForm onCreated={vi.fn()} />
      </DemoCapsProvider>,
      seededClient({ available: '50000.00' })
    )
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Amount'), '9999')
    await user.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /In the demo, a withdrawal is at most \$2,000\.00\./
    )
    expect(screen.getByLabelText('Amount')).not.toHaveAccessibleDescription(
      /10,000/
    )
  })

  it('checks the form first, and asks for no code when it is wrong', async () => {
    renderWith(<WithdrawForm onCreated={vi.fn()} />, seededClient())
    const user = await fillTransfer('10000.01')
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The largest withdrawal is $10,000.00.'
    )
    expect(prompt).not.toHaveBeenCalled()
    expect(withdrawals()).toEqual([])
  })

  it('asks for a code, then sends one request under a key', async () => {
    fetchMock.mockImplementation(async () => created({ amount: '75.25' }))
    const onCreated = vi.fn()
    renderWith(<WithdrawForm onCreated={onCreated} />, seededClient())

    const user = await fillTransfer('75.25')
    expect(submit()).toHaveTextContent(/^Withdraw \$75\.25$/)
    expect(submit()).toHaveClass('h-12', 'w-full')
    await user.click(submit())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(transfer().id))
    expect(prompt).toHaveBeenCalledTimes(1)
    // For this withdrawal, in words that say how much and to whom
    expect(prompt).toHaveBeenCalledWith({
      scope: 'withdrawal:create',
      request: {
        body: { amount: '75.25', fundingSourceId: 'fs_demo_checking' },
      },
      approval: {
        title: 'Withdraw $75.25',
        facts: [
          {
            label: 'To',
            value: 'Everyday checking, Example Bank, ending 4821',
          },
        ],
      },
    })
    const [request] = withdrawals()
    expect(new URL(request.url).pathname).toBe('/api/v1/withdrawals')
    expect(request.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(
      /^[0-9a-f-]{36}$/
    )
    expect(await request.clone().json()).toEqual({
      amount: '75.25',
      fundingSourceId: 'fs_demo_checking',
    })
    expect(withdrawals()).toHaveLength(1)
  })

  it('sends one withdrawal for two clicks in one frame', async () => {
    fetchMock.mockImplementation(async () => created())
    const onCreated = vi.fn()
    renderWith(<WithdrawForm onCreated={onCreated} />, seededClient())
    await fillTransfer('20.00')

    act(() => {
      submit().click()
      submit().click()
    })

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(withdrawals()).toHaveLength(1)
  })

  it('sends nothing when the person closes the prompt', async () => {
    prompt.mockImplementation(async () => ({ status: 'cancelled' }))
    const onCreated = vi.fn()
    renderWith(<WithdrawForm onCreated={onCreated} />, seededClient())

    const user = await fillTransfer('20.00')
    await user.click(submit())

    await waitFor(() => expect(prompt).toHaveBeenCalled())
    await waitFor(() => expect(submit()).not.toHaveAttribute('aria-busy'))
    expect(withdrawals()).toEqual([])
    expect(onCreated).not.toHaveBeenCalled()
    // Not lost to the page: back on the button that opened the prompt
    await waitFor(() => expect(submit()).toHaveFocus())
  })

  it('asks again when the server still wants a code, and resends the same request', async () => {
    let calls = 0
    fetchMock.mockImplementation(async () => {
      calls += 1
      return calls === 1
        ? problem(403, 'STEP_UP_REQUIRED', { scope: 'withdrawal:create' })
        : created()
    })
    const onCreated = vi.fn()
    renderWith(<WithdrawForm onCreated={onCreated} />, seededClient())

    const user = await fillTransfer('20.00')
    await user.click(submit())

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(prompt).toHaveBeenCalledTimes(2)
    const [first, second] = withdrawals()
    expect(second.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe(
      first.headers.get(IDEMPOTENCY_KEY_HEADER)
    )
  })

  it('says what can leave now and what cannot yet, and fills the first in with Max', async () => {
    renderWith(
      <WithdrawForm onCreated={vi.fn()} />,
      seededClient({
        available: '2500.00',
        limits: withdrawalRoom({ now: '942.74' }),
      })
    )
    expect(screen.getByText('942.74 USD').parentElement).toHaveTextContent(
      'Can leave now 942.74 USD'
    )
    expect(
      screen.getByText(/^Another \$1,557\.26 cannot leave yet\./)
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    expect(screen.getByLabelText('Amount')).toHaveValue('942.74')
    expect(submit()).toHaveTextContent('Withdraw $942.74')
  })

  it('checks the amount against what is available before asking for a code', async () => {
    renderWith(
      <WithdrawForm onCreated={vi.fn()} />,
      seededClient({ available: '50.00' })
    )
    const user = await fillTransfer('60.00')
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have $50.00 available.'
    )
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /You have \$50\.00 available\./
    )
    expect(prompt).not.toHaveBeenCalled()
    expect(withdrawals()).toEqual([])
  })

  it('shows a refusal for lack of money under the amount, and shows no success', async () => {
    // The balances on the page were out of date: the server knows better
    fetchMock.mockImplementation(async () =>
      problem(409, 'INSUFFICIENT_FUNDS', {
        detail: 'You do not have $600.00 available.',
      })
    )
    const onCreated = vi.fn()
    const client = seededClient({ available: '700.00' })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    renderWith(<WithdrawForm onCreated={onCreated} />, client)

    const user = await fillTransfer('600.00')
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have $600.00 available.'
    )
    // The balance changed under the page: it is read again, so the form
    // checks the next try against what is there now
    expect(invalidate).toHaveBeenCalledWith({ queryKey: balancesQueryKey })
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /You do not have \$600\.00 available\./
    )
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveFocus())
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('sends without asking while the server does not enforce step-up', async () => {
    fetchMock.mockImplementation(async () => created())
    const onCreated = vi.fn()
    renderWith(
      <WithdrawForm onCreated={onCreated} />,
      seededClient({ stepUpEnforced: false })
    )

    const user = await fillTransfer('20.00')
    await user.click(submit())

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(prompt).not.toHaveBeenCalled()
  })

  it('is disabled, with the reason, for a customer without a second factor', () => {
    renderWith(
      <WithdrawForm onCreated={vi.fn()} />,
      seededClient({
        capabilities: {
          ...everyAction({ allowed: true }),
          withdraw: { allowed: false, reason: 'SECOND_FACTOR_REQUIRED' },
        },
      })
    )
    expect(submit()).toBeDisabled()
    // The page says it over the form. Here it is for a screen reader
    expect(submit().closest('fieldset')).toHaveAccessibleDescription(
      /Set up an authenticator app first/
    )
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('WithdrawForm, to an address', () => {
  function renderChain(onCreated = vi.fn()) {
    const client = seededClient()
    seedDestinations(client, [
      destination(),
      destination({
        id: 'a1b2c3d4-0000-4000-8000-000000000002',
        label: 'New wallet',
        usable: false,
        usableAfter: '2026-03-02T10:00:00.000Z',
      }),
    ])
    renderWith(<WithdrawForm onCreated={onCreated} />, client)
    return onCreated
  }

  it('sends ACUSD to an address on the list, under a key, after a code', async () => {
    fetchMock.mockImplementation(async () =>
      created({ rail: 'chain', amount: '25.500000' })
    )
    const onCreated = renderChain()
    const user = userEvent.setup()

    await user.click(screen.getByRole('radio', { name: /To an address/ }))
    await user.type(screen.getByLabelText('Amount'), '25.5')
    await user.click(screen.getByRole('combobox'))
    await user.click(
      await screen.findByRole('option', { name: /My wallet, 0x5e5e/ })
    )
    expect(submit()).toHaveTextContent(/^Send 25\.50 ACUSD$/)
    await user.click(submit())

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        approval: {
          title: 'Send 25.50 ACUSD',
          facts: [{ label: 'To', value: 'My wallet, 0x5e5e...5e5e' }],
        },
      })
    )
    const [request] = withdrawals()
    expect(await request.clone().json()).toEqual({
      amount: '25.5',
      destinationId: destination().id,
    })
  })

  it('forgets an address that leaves the list, and asks for no code', async () => {
    const client = seededClient()
    seedDestinations(client, [destination()])
    renderWith(<WithdrawForm onCreated={vi.fn()} />, client)
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: /To an address/ }))
    await user.type(screen.getByLabelText('Amount'), '25')
    await user.click(screen.getByRole('combobox'))
    await user.click(
      await screen.findByRole('option', { name: /My wallet, 0x5e5e/ })
    )

    // Removed meanwhile, in the card under the form or another tab
    act(() => seedDestinations(client, []))
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose an address.'
    )
    expect(screen.getByRole('combobox')).not.toHaveTextContent(/My wallet/)
    expect(prompt).not.toHaveBeenCalled()
    expect(withdrawals()).toEqual([])
  })

  it('lists an address in its cool-off, and does not let it be picked', async () => {
    renderChain()
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: /To an address/ }))
    await user.click(screen.getByRole('combobox'))

    const waiting = await screen.findByRole('option', { name: /New wallet/ })
    expect(waiting).toHaveAttribute('aria-disabled', 'true')
    expect(waiting).toHaveTextContent(/from Mar 2, 2026/)
  })

  it('fills in with Max the ACUSD that may leave now', async () => {
    const limits = limitsBody()
    limits.withdrawal.room.ACUSD.now = '9.500000'
    const client = seededClient({ limits })
    client.setQueryData(balancesQueryKey, {
      balances: [
        {
          asset: {
            code: 'ACUSD',
            name: 'Acme USD',
            kind: 'stablecoin',
            scale: 6,
          },
          available: '25.000000',
          pending: '0.000000',
          locked: '0.000000',
        },
      ],
    })
    renderWith(<WithdrawForm onCreated={vi.fn()} />, client)
    await userEvent.click(screen.getByRole('radio', { name: /To an address/ }))
    expect(screen.getByText('9.50 ACUSD').parentElement).toHaveTextContent(
      'Can leave now 9.50 ACUSD'
    )
    expect(
      screen.getByText('Another 15.50 ACUSD cannot leave yet.')
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    expect(submit()).toHaveTextContent('Send 9.50 ACUSD')
  })

  it('checks the ACUSD limits before asking for a code', async () => {
    renderChain()
    const user = userEvent.setup()
    await user.click(screen.getByRole('radio', { name: /To an address/ }))
    await user.type(screen.getByLabelText('Amount'), '0.5')
    await user.click(submit())

    expect(await screen.findAllByRole('alert')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          textContent: 'The smallest withdrawal is 1.00 ACUSD.',
        }),
      ])
    )
    expect(prompt).not.toHaveBeenCalled()
  })
})
