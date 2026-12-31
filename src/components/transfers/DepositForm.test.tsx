import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DemoCapsProvider } from '~components/demo/demo-caps'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'

import { DepositForm } from './DepositForm'
import {
  announced,
  everyAction,
  fillTransfer,
  json,
  problem,
  renderWith,
  seededClient,
  transfer,
} from './test-helpers'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

/** The writes the form sent, with their key and body. */
async function sent() {
  const writes = fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter((request) => request.method === 'POST')
  return Promise.all(
    writes.map(async (request) => ({
      url: new URL(request.url).pathname,
      key: request.headers.get(IDEMPOTENCY_KEY_HEADER),
      body: (await request.clone().json()) as unknown,
    }))
  )
}

const submit = () => screen.getByRole('button', { name: /^Deposit/ })

describe('DepositForm', () => {
  it('says the product limits, or the demo cap in demo mode', () => {
    const { unmount } = renderWith(
      <DepositForm onCreated={vi.fn()} />,
      seededClient()
    )
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      'From $1.00 to $25,000.00 per deposit.'
    )
    unmount()
    renderWith(
      <DemoCapsProvider on>
        <DepositForm onCreated={vi.fn()} />
      </DemoCapsProvider>,
      seededClient()
    )
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      'From $1.00 to $5,000.00 per deposit in the demo.'
    )
  })

  it('names one largest amount in demo mode: the cap, in the hint and in the refusal', async () => {
    renderWith(
      <DemoCapsProvider on>
        <DepositForm onCreated={vi.fn()} />
      </DemoCapsProvider>,
      seededClient()
    )
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Amount'), '999999')
    await user.click(submit())
    const field = screen.getByLabelText('Amount')
    expect(field).toHaveAccessibleDescription(
      /In the demo, a deposit is at most \$5,000\.00\./
    )
    // Never the product's limit beside the demo's
    expect(field).not.toHaveAccessibleDescription(/25,000/)
    expect(await sent()).toEqual([])
  })

  it('names the product limit outside demo mode', async () => {
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Amount'), '999999')
    await user.click(submit())
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      /The largest deposit is \$25,000\.00\./
    )
  })

  it('says why it refused a paste, and leaves the amount as it was', async () => {
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())
    const user = userEvent.setup()
    const amount = screen.getByLabelText('Amount')
    await user.click(amount)
    await user.paste('1,234')

    expect(amount).toHaveValue('')
    expect(amount).toHaveAccessibleDescription(/could be read as two amounts/)
    expect(announced()).toMatch(/could be read as two amounts/)

    // Typing again takes the note away
    await user.type(amount, '12')
    expect(amount).not.toHaveAccessibleDescription(/two amounts/)
  })

  it('moves focus to the amount when the server refuses it', async () => {
    fetchMock.mockImplementation(async () =>
      problem(422, 'VALIDATION_FAILED', {
        errors: [{ path: 'amount', message: 'The smallest deposit is $1.00.' }],
      })
    )
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())
    const user = await fillTransfer('25.00')
    await user.click(submit())

    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveFocus())
  })

  it('sends one deposit for two clicks in one frame', async () => {
    fetchMock.mockImplementation(async () =>
      json({ transfer: transfer() }, 201)
    )
    const onCreated = vi.fn()
    renderWith(<DepositForm onCreated={onCreated} />, seededClient())
    await fillTransfer('25.00')

    // Both before React renders again: the button still looks ready
    act(() => {
      submit().click()
      submit().click()
    })

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await sent()).toHaveLength(1)
  })

  it('checks the amount against the limits before anything is sent', async () => {
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())
    const user = await fillTransfer('0.50')
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The smallest deposit is $1.00.'
    )
    expect(await sent()).toEqual([])
  })

  it('asks for an amount and an account', async () => {
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())
    // On, and says only what it does until there is an amount to send
    expect(submit()).toBeEnabled()
    expect(submit()).toHaveTextContent(/^Deposit$/)
    expect(submit()).toHaveClass('h-12', 'w-full')
    await userEvent.click(submit())
    await waitFor(() => expect(screen.getByLabelText('Amount')).toHaveFocus())

    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      'Enter an amount.',
      'Choose an account.',
    ])
    expect(await sent()).toEqual([])
  })

  it('sends one request under a key, keeps the button busy, and hands on the new transfer', async () => {
    let answer: (response: Response) => void = () => {}
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => (answer = resolve))
    )
    const onCreated = vi.fn()
    renderWith(<DepositForm onCreated={onCreated} />, seededClient())

    const user = await fillTransfer('1,120.5')
    expect(submit()).toHaveTextContent(/^Deposit \$1,120\.50$/)
    await user.click(submit())

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    // In flight: busy, and a second press sends nothing
    expect(submit()).toHaveAttribute('aria-busy', 'true')
    await user.click(submit())
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [write] = await sent()
    expect(write).toEqual({
      url: '/api/v1/deposits',
      key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      body: { amount: '1120.5', fundingSourceId: 'fs_demo_checking' },
    })
    // Nothing on screen claims success before the server answers
    expect(onCreated).not.toHaveBeenCalled()

    answer(json({ transfer: transfer({ amount: '1120.50' }) }, 201))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(transfer().id))
  })

  it('shows a refusal of the server under its field, and sends the same request again under the same key', async () => {
    fetchMock.mockImplementation(async () =>
      problem(422, 'VALIDATION_FAILED', {
        errors: [
          {
            path: 'fundingSourceId',
            message: 'Choose one of your linked accounts.',
          },
        ],
      })
    )
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())
    const user = await fillTransfer('30.00')

    await user.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose one of your linked accounts.'
    )
    await user.click(submit())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const [first, second] = await sent()
    expect(second.key).toBe(first.key)
  })

  it('takes a new key for a changed request', async () => {
    fetchMock.mockImplementation(async () =>
      problem(503, 'SERVICE_UNAVAILABLE')
    )
    renderWith(<DepositForm onCreated={vi.fn()} />, seededClient())

    const user = await fillTransfer('30.00')
    await user.click(submit())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await fillTransfer('31.00')
    await user.click(submit())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const [first, second] = await sent()
    expect(second.key).not.toBe(first.key)
  })

  it('is disabled, with the reason, for a customer who may not deposit', () => {
    renderWith(
      <DepositForm onCreated={vi.fn()} />,
      seededClient({
        capabilities: everyAction({
          allowed: false,
          reason: 'IDENTITY_NOT_VERIFIED',
        }),
      })
    )
    expect(submit()).toBeDisabled()
    // The page says it over the form. Here it is for a screen reader
    expect(submit().closest('fieldset')).toHaveAccessibleDescription(
      'Finish verification first. Until then you cannot move money.'
    )
    expect(screen.queryByRole('note')).toBeNull()
  })
})
