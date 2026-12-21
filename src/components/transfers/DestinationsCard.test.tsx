import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'

import { DestinationsCard } from './DestinationsCard'
import {
  address,
  announced,
  destination,
  everyAction,
  json,
  renderWith,
  seedDestinations,
  seededClient,
} from './test-helpers'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

const prompt = vi.fn(async (): Promise<StepUpOutcome> => ({
  status: 'verified',
  grant: {
    scope: 'destination:add',
    expiresAt: new Date(Date.now() + 300_000),
    singleUse: false,
  },
}))
let unregister: () => void = () => {}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
  prompt.mockClear()
  stepUpStore.clear()
  unregister = registerStepUpUi({ prompt })
})

afterEach(() => unregister())

const writes = () =>
  fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter((request) => request.method !== 'GET')

function renderCard(
  list = [destination()],
  coolOffHours = 24,
  client = seededClient()
) {
  seedDestinations(client, list, coolOffHours)
  renderWith(<DestinationsCard />, client)
}

describe('DestinationsCard', () => {
  it('lists the addresses, says which are ready, and how long a new one waits', () => {
    renderCard([
      destination(),
      destination({
        id: 'a1b2c3d4-0000-4000-8000-000000000002',
        label: 'New wallet',
        usable: false,
        usableAfter: '2026-03-02T10:00:00.000Z',
      }),
    ])
    const items = screen.getAllByRole('listitem')
    expect(within(items[0]).getByText('Ready')).toBeInTheDocument()
    // The whole address, not only a short form behind a hover title
    expect(within(items[0]).getByText(address)).toBeVisible()
    expect(within(items[1]).getByText(/^From Mar 2, 2026/)).toBeInTheDocument()
    expect(
      screen.getByText(/A new address can be used 24 hours after you add it/)
    ).toBeInTheDocument()
  })

  it('checks a new address before asking for a code', async () => {
    renderCard([])
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Name'), 'Mine')
    await user.type(screen.getByLabelText('Address'), '0x1234')
    await user.click(screen.getByRole('button', { name: /Add address/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An address is 0x followed by 40 characters from 0 to 9 and a to f.'
    )
    expect(prompt).not.toHaveBeenCalled()
    expect(writes()).toEqual([])
  })

  it('asks for a code, then adds the address under a key', async () => {
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST'
        ? json({ destination: destination({ usable: false }) }, 201)
        : json({ destinations: [], coolOffHours: 24 })
    )
    renderCard([])
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Name'), 'My wallet')
    await user.type(screen.getByLabelText('Address'), address)
    await user.click(screen.getByRole('button', { name: /Add address/ }))

    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(prompt).toHaveBeenCalledWith({ scope: 'destination:add' })
    const [request] = writes()
    expect(new URL(request.url).pathname).toBe('/api/v1/destinations')
    expect(request.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(
      /^[0-9a-f-]{36}$/
    )
    expect(await request.clone().json()).toEqual({
      label: 'My wallet',
      address,
    })
    await waitFor(() =>
      expect(screen.getByLabelText('Address')).toHaveValue('')
    )
  })

  it('offers a list of names instead of a text field when given one, as the demo does', async () => {
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST'
        ? json({ destination: destination({ usable: false }) }, 201)
        : json({ destinations: [], coolOffHours: 24 })
    )
    const client = seededClient()
    seedDestinations(client, [], 24)
    renderWith(
      <DestinationsCard labelChoices={['My wallet', 'A friend']} />,
      client
    )
    const user = userEvent.setup()
    // Nothing to type a name into
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    await user.click(screen.getByRole('combobox', { name: 'Name' }))
    expect(
      (await screen.findAllByRole('option')).map((option) => option.textContent)
    ).toEqual(['My wallet', 'A friend'])
    await user.click(screen.getByRole('option', { name: 'A friend' }))
    await user.type(screen.getByLabelText('Address'), address)
    await user.click(screen.getByRole('button', { name: /Add address/ }))

    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(await writes()[0].clone().json()).toEqual({
      label: 'A friend',
      address,
    })
    // Ready for the next one, with no name chosen
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Name' })).toHaveTextContent(
        'Choose a name'
      )
    )
  })

  it('keeps adding an address closed, with the reason, for a customer who may not withdraw', async () => {
    renderCard(
      [],
      24,
      seededClient({
        capabilities: {
          ...everyAction({ allowed: true }),
          withdraw: { allowed: false, reason: 'IDENTITY_NOT_VERIFIED' },
        },
      })
    )
    const add = screen.getByRole('button', { name: /Add address/ })
    expect(add).toBeDisabled()
    expect(screen.getByRole('note')).toHaveTextContent(/finish verification/i)

    await userEvent.click(add)
    expect(prompt).not.toHaveBeenCalled()
    expect(writes()).toEqual([])
  })

  it('removes an address with a key, and asks for no code', async () => {
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'DELETE'
        ? json({
            destination: destination({ removedAt: '2026-03-01T11:00:00.000Z' }),
          })
        : json({ destinations: [], coolOffHours: 24 })
    )
    renderCard()
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove My wallet' })
    )

    await waitFor(() => expect(writes()).toHaveLength(1))
    // The button it was on is gone: focus goes to the list's heading,
    // and the removal is said out loud
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Your addresses' })
      ).toHaveFocus()
    )
    expect(announced()).toBe('My wallet was removed from your addresses.')
    const [request] = writes()
    expect(request.method).toBe('DELETE')
    expect(new URL(request.url).pathname).toBe(
      `/api/v1/destinations/${destination().id}`
    )
    expect(request.headers.get(IDEMPOTENCY_KEY_HEADER)).toBeTruthy()
    expect(prompt).not.toHaveBeenCalled()
  })
})
