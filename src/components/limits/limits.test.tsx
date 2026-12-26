import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DemoCapsProvider } from '~components/demo/demo-caps'

import { percentUsed } from './LimitBars'
import { LimitsCard } from './LimitsCard'
import { limitsQueryKey, untilMoreMayMove, type Limits } from './limits-query'
import { RoomNote, type RoomNoteProps } from './RoomNote'
import { limitsBody, withdrawalRoom } from './test-helpers'
import { useMostNow } from './use-room'

const fetchMock = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
vi.stubGlobal('fetch', fetchMock)

const NOW = new Date('2026-12-24T09:00:00.000Z')
const later = { at: '2026-12-29T14:05:00.000Z', more: '500.00' }

beforeEach(() => {
  vi.stubEnv('TZ', 'America/New_York')
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function inside(limits: Limits | null, children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (limits) client.setQueryData(limitsQueryKey, limits)
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

describe('RoomNote', () => {
  const note = (limits: Limits | null, props: Partial<RoomNoteProps> = {}) => {
    const { container } = render(
      inside(
        limits,
        <RoomNote kind="withdrawal" asset="USD" amount="" {...props} />
      )
    )
    return container.textContent
  }
  const tight = withdrawalRoom({ now: '942.74', next: later })

  it('says how much may leave now, and how much more from when', () => {
    expect(note(tight)).toBe(
      'You can send $942.74 now. $500.00 more from December 29.'
    )
  })

  it('says nothing that the balance and the hint of the field say already', () => {
    // As much as one withdrawal may be
    expect(note(withdrawalRoom({ now: '10000.00' }))).toBe('')
    // All they have
    expect(note(withdrawalRoom({ now: '942.74', stop: 'BALANCE' }))).toBe('')
    // Until it is known
    expect(note(null)).toBe('')
  })

  it('turns into the reason once the amount is too large, and back', () => {
    const line = 'You can send $942.74 now. $500.00 more from December 29.'
    const view = (amount: string) =>
      inside(tight, <RoomNote kind="withdrawal" asset="USD" amount={amount} />)
    const { container, rerender } = render(view('942.74'))
    expect(container.textContent).toBe(line)
    // Half typed: still a number that fits, or no number yet
    for (const amount of ['9', '94.', '.', '']) {
      rerender(view(amount))
      expect(container.textContent, amount).toBe(line)
    }
    rerender(view('942.75'))
    expect(screen.getByText(/Your limit is/)).toHaveTextContent(
      `Your limit is $10,000.00 in 24 hours. ${line}`
    )
    rerender(view('942.7'))
    expect(container.textContent).toBe(line)
  })

  it('has a reason for what the bank can take back, and for a balance', () => {
    const held = withdrawalRoom({
      now: '40.00',
      stop: 'DEPOSIT_NOT_CLEARED',
      next: later,
    })
    held.held = { amount: '500.00', clearAt: later.at, days: 5 }
    expect(note(held, { amount: '41' })).toBe(
      'Your bank can still take back $500.00 of what you deposited, so that much has to stay. You can send $40.00 now. $500.00 more from December 29.'
    )
    const all = withdrawalRoom({ now: '942.74', stop: 'BALANCE' })
    expect(note(all, { amount: '943' })).toBe('You have $942.74 available.')
  })

  it('says of money from a sale that it is, and why it stays once that is asked for', () => {
    const sold = withdrawalRoom({
      now: '942.74',
      stop: 'SALE_NOT_SETTLED',
      next: { at: later.at, more: '300.00' },
    })
    sold.unsettled = { amount: '300.00', settlesAt: later.at }
    expect(note(sold, { amount: '900' })).toBe(
      'You can send $942.74 now. $300.00 more from December 29, when the broker has paid for shares you sold.'
    )
    expect(note(sold, { amount: '943' })).toBe(
      '$300.00 from shares you sold has not settled yet. You can send $942.74 now. $300.00 more from December 29.'
    )
  })

  it('says that nothing leaves after a recovery before anything is typed', () => {
    const limits = withdrawalRoom({
      now: '0.00',
      stop: 'RECOVERY_HOLD',
      next: later,
    })
    const words =
      'You got back into your account a short while ago. To keep your money safe, none of it leaves yet. You can send $500.00 from December 29.'
    expect(note(limits)).toBe(words)
    expect(note(limits, { amount: '10' })).toBe(words)
    // Money can still come in
    expect(note(limits, { kind: 'deposit' })).toBe('')
  })

  it('reads the room of ACUSD, and that of a deposit', () => {
    const limits = limitsBody()
    limits.withdrawal.room.ACUSD.now = '9.500000'
    limits.deposit.room.USD.now = '100.00'
    expect(note(limits, { asset: 'ACUSD' })).toBe(
      'You can send 9.50 ACUSD now.'
    )
    expect(note(limits, { asset: 'ACUSD', amount: '9.500001' })).toMatch(
      /^Your limit is \$10,000\.00 in 24 hours\./
    )
    expect(note(limits, { kind: 'deposit' })).toBe(
      'You can deposit $100.00 now.'
    )
  })

  it('goes by the cap of the demo there', () => {
    const inDemo = (now: string) =>
      render(
        inside(
          withdrawalRoom({ now }),
          <DemoCapsProvider on>
            <RoomNote kind="withdrawal" asset="USD" amount="" />
          </DemoCapsProvider>
        )
      ).container.textContent
    expect(inDemo('1975.00')).toBe('You can send $1,975.00 now.')
    expect(inDemo('2000.00')).toBe('')
  })

  it('is written by the server in UTC, since it does not know the reader', () => {
    expect(
      renderToString(
        inside(tight, <RoomNote kind="withdrawal" asset="USD" amount="" />)
      )
    ).toContain('$500.00 more from December 29, 14:05 UTC.')
  })
})

describe('useMostNow', () => {
  const most = (
    limits: Limits | null,
    available: string | undefined,
    {
      asset = 'USD',
      demo = false,
    }: { asset?: 'USD' | 'ACUSD'; demo?: boolean } = {}
  ) =>
    renderHook(() => useMostNow('withdrawal', asset, available), {
      wrapper: ({ children }) =>
        inside(
          limits,
          <DemoCapsProvider on={demo}>{children}</DemoCapsProvider>
        ),
    }).result.current

  it('is all they have, until less than that may leave now', () => {
    expect(most(limitsBody(), '379.50')).toBe('379.50')
    const tight = withdrawalRoom({ now: '942.74' })
    expect(most(tight, '2500.00')).toBe('942.74')
    expect(most(tight, '100.00')).toBe('100.00')
    // A deposit that can be taken back: none of it, for now
    expect(most(withdrawalRoom({ now: '0.00' }), '2500.00')).toBe('0.00')
  })

  it('is no more than one withdrawal may be, by the product or by the demo', () => {
    const rich = withdrawalRoom({ now: '50000.00' })
    expect(most(rich, '40000.00')).toBe('10000.00')
    expect(most(rich, '40000.00', { demo: true })).toBe('2000.00')
  })

  it('reads the room of ACUSD in its own decimals', () => {
    const limits = limitsBody()
    limits.withdrawal.room.ACUSD.now = '9.500000'
    expect(most(limits, '25.000001', { asset: 'ACUSD' })).toBe('9.500000')
  })

  it('is what they have while the limits are not known, and nothing before that is', () => {
    expect(most(null, '2500.00')).toBe('2500.00')
    expect(most(limitsBody(), undefined)).toBeUndefined()
  })
})

describe('LimitsCard', () => {
  const used = limitsBody({
    nextLevel: { level: 'standard', at: '2027-01-14T10:00:00.000Z' },
    held: { amount: '400.00', clearAt: later.at, days: 5 },
    unsettled: { amount: '300.00', settlesAt: later.at },
  })
  used.withdrawal.day = { limit: '2000.00', used: '300.00' }
  used.withdrawal.month = { limit: '10000.00', used: '10000.00' }
  used.deposit.day = { limit: '5000.00', used: '0.00' }

  const bars = () =>
    screen
      .getAllByRole('progressbar', { hidden: true })
      .map((bar) => [
        bar.getAttribute('aria-label'),
        bar.getAttribute('aria-valuenow'),
      ])

  it('shows how far each limit is used, with its numbers', () => {
    render(inside(used, <LimitsCard kind="withdrawal" />))
    expect(screen.getByRole('heading', { name: 'Your limits' })).toBeVisible()
    expect(screen.getByText('Sent in 24 hours').nextSibling).toHaveTextContent(
      '$300.00 of $2,000.00'
    )
    expect(screen.getByText('Sent in 30 days').nextSibling).toHaveTextContent(
      '$10,000.00 of $10,000.00'
    )
    expect(bars()).toEqual([
      ['Sent in 24 hours', '15'],
      ['Sent in 30 days', '100'],
    ])
  })

  it('says what a new deposit and a sale are good for, and what the next level brings', () => {
    render(inside(used, <LimitsCard kind="withdrawal" />))
    expect(
      screen.getByText(
        'Your bank can still take back $400.00 of what you deposited. You can trade and convert what is left of it, and it cannot all leave before December 29.'
      )
    ).toBeVisible()
    expect(
      screen.getByText(
        '$300.00 from shares you sold has not settled yet. You can trade and convert what is left of it, and it cannot all leave before December 29.'
      )
    ).toBeVisible()
    expect(
      screen.getByText(
        'From January 14 you can send up to $10,000.00 in 24 hours and $50,000.00 in 30 days.'
      )
    ).toBeVisible()
  })

  it('is about deposits beside a deposit', () => {
    render(inside(used, <LimitsCard kind="deposit" />))
    expect(bars()).toEqual([
      ['Deposited in 24 hours', '0'],
      ['Deposited in 30 days', '0'],
    ])
    expect(screen.queryByText(/take back|not settled/)).toBeNull()
    expect(screen.getByText(/^From January 14 you can deposit/)).toBeVisible()
  })

  it('is not there while the limits cannot be read', () => {
    const { container } = render(inside(null, <LimitsCard kind="withdrawal" />))
    expect(container).toBeEmptyDOMElement()
  })
})

describe('percentUsed', () => {
  it('never says nothing of a little, or all of nearly all', () => {
    expect(percentUsed(0n, 1_000_000n)).toBe(0)
    expect(percentUsed(1n, 1_000_000n)).toBe(1)
    expect(percentUsed(999_999n, 1_000_000n)).toBe(99)
    expect(percentUsed(1_000_000n, 1_000_000n)).toBe(100)
    // A level that staff lowered
    expect(percentUsed(9_000_000n, 1_000_000n)).toBe(900)
  })
})

describe('untilMoreMayMove', () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString()

  it('waits for the first moment there is, and a second more', () => {
    const limits = limitsBody({
      nextLevel: { level: 'standard', at: at(90_000) },
    })
    limits.withdrawal.room.USD.next = { at: at(60_000), more: '1.00' }
    limits.deposit.room.USD.next = { at: at(80_000), more: '1.00' }
    expect(untilMoreMayMove(limits)).toBe(61_000)
    limits.withdrawal.room.USD.next = null
    expect(untilMoreMayMove(limits)).toBe(81_000)
    limits.deposit.room.USD.next = null
    expect(untilMoreMayMove(limits)).toBe(91_000)
  })

  it('neither hurries nor waits longer than a timer can', () => {
    const next = (ms: number) =>
      untilMoreMayMove(withdrawalRoom({ next: { at: at(ms), more: '1.00' } }))
    expect(next(-5_000)).toBe(10_000)
    expect(next(30 * 86_400_000)).toBe(2 ** 31 - 1)
    expect(untilMoreMayMove(limitsBody())).toBe(false)
    expect(untilMoreMayMove(undefined)).toBe(false)
  })
})
