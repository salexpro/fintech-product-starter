import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { limitsQueryKey } from '~components/limits/limits-query'
import { limitsBody, withdrawalRoom } from '~components/limits/test-helpers'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'

import { DepositForm } from './DepositForm'
import {
  destination,
  fillTransfer,
  json,
  problem,
  renderWith,
  seedDestinations,
  seededClient,
  transfer,
} from './test-helpers'
import { WithdrawForm } from './WithdrawForm'

// How much may move, under the amount of both forms and before anything is
// sent. The words are tested in src/domain/limits/copy.test.ts.

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

const prompt = vi.fn(async (): Promise<StepUpOutcome> => ({
  status: 'verified',
  grant: {
    scope: 'withdrawal:create',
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

const sent = (method: string) =>
  fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter((request) => request.method === method)
    .map(({ url }) => new URL(url).pathname)

const amount = () => screen.getByLabelText('Amount')
const press = () =>
  userEvent.click(
    screen.getByRole('button', { name: /^(Withdraw|Send|Deposit)/ })
  )

const detail = 'Your limit is $10,000.00 in 24 hours. You can send $5.00 now.'
const refused = () => problem(409, 'LIMIT_REACHED', { detail })

describe('the withdrawal form', () => {
  it('says under the amount how much may leave now', () => {
    const limits = withdrawalRoom({ now: '120.00' })
    renderWith(<WithdrawForm />, seededClient({ limits }))
    expect(amount()).toHaveAccessibleDescription(
      'From $1.00 to $10,000.00 per withdrawal. You can send $120.00 now.'
    )
  })

  it('refuses more than that before it asks for a code, and says why once', async () => {
    const limits = withdrawalRoom({ now: '120.00' })
    renderWith(<WithdrawForm />, seededClient({ limits }))
    await fillTransfer('120.01')
    // Under the amount at once, and on the button never as if it could go
    expect(screen.getByText(/^Your limit is/)).toBeVisible()
    await press()
    expect(prompt).not.toHaveBeenCalled()
    expect(sent('POST')).toEqual([])
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your limit is $10,000.00 in 24 hours. You can send $120.00 now.'
    )
    expect(screen.getAllByText(/Your limit is/)).toHaveLength(1)
    expect(amount()).toHaveFocus()
  })

  it('goes by the room of ACUSD for an address', async () => {
    const limits = limitsBody()
    limits.withdrawal.room.ACUSD = {
      now: '30.000000',
      stop: 'LIMIT_30_DAYS',
      next: null,
    }
    const client = seededClient({ limits })
    client.setQueryData(['get', '/api/v1/balances', {}], {
      balances: [
        {
          asset: { code: 'ACUSD', name: 'ACUSD', kind: 'stablecoin', scale: 6 },
          available: '900.000000',
          pending: '0.000000',
          locked: '0.000000',
        },
      ],
    })
    seedDestinations(client, [destination()])
    renderWith(<WithdrawForm />, client)
    await userEvent.click(screen.getByRole('radio', { name: /To an address/ }))
    expect(amount()).toHaveAccessibleDescription(
      /You can send 30\.00 ACUSD now\.$/
    )
    await userEvent.type(amount(), '31')
    expect(
      screen.getByText(/^Your limit is \$50,000\.00 in 30 days\./)
    ).toBeVisible()
  })

  it("shows the server's refusal under the amount, and reads the limits again", async () => {
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST' ? refused() : never()
    )
    renderWith(<WithdrawForm />, seededClient())
    await fillTransfer('25.00')
    await press()
    expect(await screen.findByText(detail)).toHaveAttribute('role', 'alert')
    expect(amount()).toBeInvalid()
    expect(sent('GET')).toContain('/api/v1/me/limits')
  })
})

describe('the deposit form', () => {
  it('refuses more than may come in before anything is sent', async () => {
    const limits = limitsBody()
    limits.deposit.room.USD.now = '100.00'
    renderWith(<DepositForm />, seededClient({ limits }))
    expect(amount()).toHaveAccessibleDescription(
      'From $1.00 to $25,000.00 per deposit. You can deposit $100.00 now.'
    )
    await fillTransfer('100.01')
    await press()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your limit is $25,000.00 in 24 hours. You can deposit $100.00 now.'
    )
    expect(sent('POST')).toEqual([])
  })

  it("shows the server's refusal under the amount, and reads the limits again", async () => {
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST' ? refused() : never()
    )
    renderWith(<DepositForm />, seededClient())
    await fillTransfer('25.00')
    await press()
    expect(await screen.findByText(detail)).toBeVisible()
    expect(amount()).toBeInvalid()
    expect(sent('GET')).toContain('/api/v1/me/limits')
  })

  it('counts a new deposit from the moment the server has it, and keeps nobody waiting for that', async () => {
    const onCreated = vi.fn()
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST'
        ? json({ transfer: transfer({ id: 'new_one' }) }, 201)
        : never()
    )
    const client = seededClient()
    renderWith(<DepositForm onCreated={onCreated} />, client)
    await fillTransfer('25.00')
    await press()
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('new_one'))
    expect(client.getQueryState(limitsQueryKey)?.isInvalidated).toBe(true)
  })
})
