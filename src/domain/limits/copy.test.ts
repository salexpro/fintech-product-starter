import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inDollars } from '../money/dollars'
import {
  freeFrom,
  heldLine,
  nextLevelLine,
  restLine,
  roomLine,
  roomReason,
  roomRefusal,
  type RoomWordsInput,
  unsettledLine,
  usedOfLimit,
} from './copy'
import {
  heldDeposits,
  roomToSend,
  type RoomFacts,
  type RoomTransfer,
} from './room'

const now = new Date('2026-12-24T09:00:00.000Z')
const usd = (cents: bigint) => inDollars('USD', cents)

const words = (changes: Partial<RoomWordsInput> = {}): RoomWordsInput => ({
  kind: 'withdrawal',
  asset: 'USD',
  room: {
    now: 942_74n,
    stop: 'LIMIT_24_HOURS',
    next: { at: new Date('2026-12-29T14:04:10.001Z'), more: 500_00n },
  },
  limits: { day: usd(10_000_00n), month: usd(50_000_00n) },
  held: usd(400_00n),
  unsettled: usd(300_00n),
  now,
  ...changes,
})

describe('when something is free', () => {
  // The zone of the browser is the one of the process in a test
  beforeEach(() => void vi.stubEnv('TZ', 'America/New_York'))
  afterEach(() => void vi.unstubAllEnvs())

  it('is the time today and tomorrow, and the date after that', () => {
    // 4:00 in the morning in New York
    expect(freeFrom(new Date('2026-12-24T19:05:00.000Z'), now)).toBe('2:05 PM')
    // Already the next day in UTC, and still the same one there
    expect(freeFrom(new Date('2026-12-25T04:59:00.000Z'), now)).toBe('11:59 PM')
    expect(freeFrom(new Date('2026-12-25T05:00:00.000Z'), now)).toBe(
      'tomorrow at 12:00 AM'
    )
    expect(freeFrom(new Date('2026-12-26T04:59:00.000Z'), now)).toBe(
      'tomorrow at 11:59 PM'
    )
    expect(freeFrom(new Date('2026-12-26T05:00:00.000Z'), now)).toBe(
      'December 26'
    )
  })

  it('is never too early: a part of a minute counts as one', () => {
    const at = (time: string) => new Date(`2026-12-24T${time}Z`)
    expect(freeFrom(at('19:05:00.001'), now)).toBe('2:06 PM')
    // Which can be the next day
    expect(freeFrom(new Date('2026-12-25T04:59:00.001Z'), now)).toBe(
      'tomorrow at 12:00 AM'
    )
  })

  it('is in UTC, and says so, where nobody knows the zone of the reader', () => {
    expect(freeFrom(new Date('2026-12-24T19:05:00.000Z'), now, 'UTC')).toBe(
      'December 24, 19:05 UTC'
    )
    expect(freeFrom(new Date('2026-12-29T00:00:00.000Z'), now, 'UTC')).toBe(
      'December 29, 00:00 UTC'
    )
  })
})

describe('the line under an amount', () => {
  it('says how much now, and how much more from when', () => {
    expect(roomLine(words())).toBe(
      'You can send $942.74 now. $500.00 more from December 29.'
    )
    expect(
      roomLine(
        words({
          kind: 'deposit',
          room: { now: 100_00n, stop: 'LIMIT_30_DAYS', next: null },
        })
      )
    ).toBe('You can deposit $100.00 now.')
  })

  it('says that money from a sale is that', () => {
    const next = { at: new Date('2026-12-28T14:00:00.000Z'), more: 300_00n }
    const sale = { stop: 'SALE_NOT_SETTLED', next } as const
    expect(roomLine(words({ room: { now: 942_74n, ...sale } }))).toBe(
      'You can send $942.74 now. $300.00 more from December 28, when the broker has paid for shares you sold.'
    )
    expect(roomLine(words({ room: { now: 0n, ...sale } }))).toBe(
      'You can send $300.00 from December 28, when the broker has paid for shares you sold.'
    )
    // All of it went into other shares, and a limit is in the way after it
    expect(roomLine(words({ room: { now: 0n, ...sale, next: null } }))).toBe(
      'You cannot send anything now.'
    )
  })

  it('has a sentence for each way there is nothing now', () => {
    const next = words().room.next
    const none = (room: Partial<RoomWordsInput['room']>, asset = 'USD') =>
      roomLine(
        words({
          asset: asset as 'USD' | 'ACUSD',
          room: { now: 0n, stop: 'LIMIT_24_HOURS', next: null, ...room },
        })
      )
    expect(none({ next })).toBe('You can send $500.00 from December 29.')
    expect(none({ stop: 'BALANCE' })).toBe('You have no dollars to send.')
    expect(none({ stop: 'BALANCE' }, 'ACUSD')).toBe(
      'You have no ACUSD to send.'
    )
    expect(none({ stop: 'DEPOSIT_NOT_CLEARED' })).toBe(
      'You cannot send anything now.'
    )
  })
})

describe('the line under what can leave of a balance', () => {
  const next = { at: new Date('2026-12-29T14:04:10.001Z'), more: 500_00n }
  const line = (room: RoomWordsInput['room'], has: bigint) =>
    restLine(words({ room }), has)

  it('says how much more there is, and from when it can leave', () => {
    // A new deposit that is held whole
    const held = { now: 0n, stop: 'DEPOSIT_NOT_CLEARED', next } as const
    expect(line(held, 500_00n)).toBe('$500.00 can leave from December 29.')
    // A limit lets a part of it go on that day
    expect(line({ ...held, stop: 'LIMIT_24_HOURS' }, 900_00n)).toBe(
      '$900.00 cannot leave yet. From December 29, $500.00 of it can.'
    )
    // No date is known
    expect(line({ ...held, next: null }, 900_00n)).toBe(
      '$900.00 cannot leave yet.'
    )
  })

  it('says that money from a sale is that', () => {
    expect(
      line({ now: 100_00n, stop: 'SALE_NOT_SETTLED', next }, 600_00n)
    ).toBe(
      'Another $500.00 can leave from December 29, when the broker has paid for shares you sold.'
    )
  })

  it('says nothing when all of it can, and after a recovery why none can', () => {
    expect(line({ now: 500_00n, stop: 'BALANCE', next: null }, 500_00n)).toBe(
      null
    )
    expect(line({ now: 900_00n, stop: 'LIMIT_24_HOURS', next }, 500_00n)).toBe(
      null
    )
    expect(line({ now: 0n, stop: 'RECOVERY_HOLD', next }, 500_00n)).toBe(
      'You got back into your account a short while ago. To keep your money safe, none of it leaves yet. You can send $500.00 from December 29.'
    )
  })
})

describe('why more than that cannot move', () => {
  const because = (stop: RoomWordsInput['room']['stop']) =>
    roomReason(words({ room: { ...words().room, stop } }))

  it('names the rule and its number', () => {
    expect(because('BALANCE')).toBe('You have $942.74 available.')
    expect(because('LIMIT_24_HOURS')).toBe(
      'Your limit is $10,000.00 in 24 hours.'
    )
    expect(because('LIMIT_30_DAYS')).toBe(
      'Your limit is $50,000.00 in 30 days.'
    )
    expect(because('DEPOSIT_NOT_CLEARED')).toBe(
      'Your bank can still take back $400.00 of what you deposited, so that much has to stay.'
    )
    expect(because('SALE_NOT_SETTLED')).toBe(
      '$300.00 from shares you sold has not settled yet.'
    )
  })

  it('comes before how much can, except for a balance, which says it all', () => {
    expect(roomRefusal(words())).toBe(
      'Your limit is $10,000.00 in 24 hours. You can send $942.74 now. $500.00 more from December 29.'
    )
    expect(
      roomRefusal(words({ room: { ...words().room, stop: 'BALANCE' } }))
    ).toBe('You have $942.74 available.')
    // The reason has named the sale already
    expect(
      roomRefusal(
        words({
          room: {
            now: 942_74n,
            stop: 'SALE_NOT_SETTLED',
            next: { at: new Date('2026-12-28T14:00:00.000Z'), more: 300_00n },
          },
        })
      )
    ).toBe(
      '$300.00 from shares you sold has not settled yet. You can send $942.74 now. $300.00 more from December 28.'
    )
  })
})

describe('the words of the card', () => {
  const at = new Date('2026-12-29T14:05:00.000Z')

  it('never say less is used than is', () => {
    expect(
      usedOfLimit({ limit: usd(2_000_00n), used: inDollars('ACUSD', 1n) })
    ).toBe('$0.01 of $2,000.00')
    // A level that staff lowered
    expect(usedOfLimit({ limit: usd(2_000_00n), used: usd(9_000_00n) })).toBe(
      '$9,000.00 of $2,000.00'
    )
  })

  it('say what a deposit is good for until it can leave', () => {
    expect(heldLine({ amount: usd(400_00n), clearAt: at }, now, 'UTC')).toBe(
      'Your bank can still take back $400.00 of what you deposited. You can trade and convert what is left of it, and it cannot all leave before December 29, 14:05 UTC.'
    )
    expect(heldLine({ amount: usd(400_00n), clearAt: null }, now)).toBe(
      'Your bank can still take back $400.00 of what you deposited. You can trade and convert what is left of it.'
    )
    expect(heldLine({ amount: 0n, clearAt: null }, now)).toBeNull()
  })

  it('do not say that all of it stays, when a part can leave before', () => {
    const monday = new Date('2026-03-02T09:00:00Z')
    const wednesday = new Date('2026-03-04T09:00:00Z')
    const deposit = (amount: bigint, settledAt: Date): RoomTransfer => ({
      kind: 'deposit',
      asset: 'USD',
      amount,
      state: 'settled',
      parkedFrom: null,
      createdAt: settledAt,
      settledAt,
    })
    const facts: RoomFacts = {
      now: new Date('2026-03-04T10:00:00Z'),
      customer: {
        verifiedAt: new Date('2025-01-01T00:00:00Z'),
        setLevel: null,
      },
      transfers: [deposit(1_000_00n, monday), deposit(200_00n, wednesday)],
      sales: [],
      holdDays: 5,
      recoveryHoldUntil: null,
    }
    const holdings = {
      usd: { available: 1_200_00n, pending: 0n },
      acusd: { available: 0n },
    }
    const held = heldDeposits(facts, holdings)
    // The line under the amount, on the same page
    expect(
      roomLine(
        words({
          room: roomToSend('USD', facts, holdings),
          held: held.amount,
          now: facts.now,
        })
      )
    ).toBe('You can send $1,000.00 from March 7.')
    expect(heldLine(held, facts.now, 'UTC')).toMatch(
      /^Your bank can still take back \$1,200\.00 .* it cannot all leave before March 9/
    )
  })

  it('say what money from a sale is good for until it settles', () => {
    expect(
      unsettledLine({ amount: usd(300_00n), settlesAt: at }, now, 'UTC')
    ).toBe(
      '$300.00 from shares you sold has not settled yet. You can trade and convert what is left of it, and it cannot all leave before December 29, 14:05 UTC.'
    )
    expect(unsettledLine({ amount: 0n, settlesAt: null }, now)).toBeNull()
  })

  it('say what comes with the next level', () => {
    const next = { level: 'standard', at } as const
    expect(nextLevelLine('withdrawal', next, now, 'UTC')).toBe(
      'From December 29, 14:05 UTC you can send up to $10,000.00 in 24 hours and $50,000.00 in 30 days.'
    )
    expect(nextLevelLine('deposit', next, now, 'UTC')).toBe(
      'From December 29, 14:05 UTC you can deposit up to $25,000.00 in 24 hours and $100,000.00 in 30 days.'
    )
    expect(nextLevelLine('deposit', null, now)).toBeNull()
  })
})
