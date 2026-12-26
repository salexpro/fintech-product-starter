import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  isClosedState,
  STATES_BY_KIND,
  type TransferState,
} from '../transfers/states'
import {
  DAY_MS,
  LEVEL_LIMITS,
  LIMIT_LEVELS,
  LIMIT_WINDOWS,
  NEW_LEVEL_DAYS,
  type LimitLevel,
} from './levels'
import {
  heldDeposits,
  limitUse,
  roomToDeposit,
  roomToSend,
  unsettledSales,
  type Holdings,
  type RoomFacts,
  type RoomSale,
  type RoomTransfer,
} from './room'

const NOW = new Date('2026-12-24T10:00:00.000Z')
const HOUR_MS = 3_600_000
const HOLD_DAYS = 5
const ago = (ms: number) => new Date(NOW.getTime() - ms)

const usdOf = (dollars: number) => BigInt(dollars) * 100n
const acusdOf = (dollars: number) => BigInt(dollars) * 1_000_000n

const sent = (change: Partial<RoomTransfer> = {}): RoomTransfer => ({
  kind: 'withdrawal',
  asset: 'USD',
  amount: usdOf(100),
  state: 'settled',
  parkedFrom: null,
  createdAt: ago(HOUR_MS),
  settledAt: null,
  ...change,
})
const deposited = (change: Partial<RoomTransfer> = {}): RoomTransfer =>
  sent({ kind: 'deposit', settledAt: ago(HOUR_MS), ...change })

const factsOf = (
  transfers: RoomTransfer[],
  change: Partial<Omit<RoomFacts, 'transfers'>> = {}
): RoomFacts => ({
  now: NOW,
  customer: { verifiedAt: ago(100 * DAY_MS), setLevel: null },
  sales: [],
  holdDays: HOLD_DAYS,
  recoveryHoldUntil: null,
  ...change,
  transfers,
})
/** A sale the broker pays for in so many hours. */
const sold = (dollars: number, hours: number): RoomSale => ({
  amount: usdOf(dollars),
  settlesAt: ago(-hours * HOUR_MS),
})
const holding = (usd: bigint, acusd = 0n, pending = 0n): Holdings => ({
  usd: { available: usd, pending },
  acusd: { available: acusd },
})
const RICH = holding(usdOf(1_000_000), acusdOf(1_000_000))

const DAY_LIMIT = usdOf(10_000)

describe('the limits over time', () => {
  it('leave the limit when nothing has moved, and what is left of it after', () => {
    expect(roomToSend('USD', factsOf([]), RICH)).toEqual({
      now: DAY_LIMIT,
      stop: 'LIMIT_24_HOURS',
      next: null,
    })
    const facts = factsOf([sent({ amount: usdOf(4_000) })])
    expect(roomToSend('USD', facts, RICH)).toEqual({
      now: usdOf(6_000),
      stop: 'LIMIT_24_HOURS',
      next: { at: new Date(NOW.getTime() + 23 * HOUR_MS), more: usdOf(4_000) },
    })
  })

  it('count a bank and a chain together, one ACUSD for a dollar', () => {
    const facts = factsOf([
      sent({ amount: usdOf(4_000) }),
      sent({ asset: 'ACUSD', amount: 1_000_250000n }),
    ])
    // Less than a cent is not room for a cent
    expect(roomToSend('ACUSD', facts, RICH).now).toBe(4_999_750000n)
    expect(roomToSend('USD', facts, RICH).now).toBe(4_999_75n)
    const odd = factsOf([sent({ asset: 'ACUSD', amount: 1n })])
    expect(roomToSend('USD', odd, RICH).now).toBe(9_999_99n)
  })

  it.each([
    ['one that waits for a person', { state: 'held' as const }],
    [
      'one that is parked',
      { state: 'parked' as const, parkedFrom: 'submitting' as const },
    ],
    ['one just asked for', { state: 'created' as const }],
  ])('count %s', (_, change) => {
    expect(
      roomToSend('USD', factsOf([sent({ amount: 1_00n, ...change })]), RICH).now
    ).toBe(DAY_LIMIT - 1_00n)
  })

  it.each(['failed', 'rejected', 'returned'] as const)(
    'give the part of one that %s back',
    (state) => {
      expect(roomToSend('USD', factsOf([sent({ state })]), RICH).now).toBe(
        DAY_LIMIT
      )
    }
  )

  it.each(['day', 'month'] as const)(
    'count a transfer to the last millisecond of the %s',
    (window) => {
      const used = (age: number) =>
        limitUse(
          'withdrawal',
          window,
          factsOf([sent({ createdAt: ago(age), amount: 1_00n })])
        ).used
      const length = LIMIT_WINDOWS[window]
      expect(used(length - 1)).toBe(1_000000n)
      expect(used(length)).toBe(0n)
      expect(used(length + 1)).toBe(0n)
      // Written by a server whose clock is ahead
      expect(used(-5_000)).toBe(1_000000n)
    }
  )

  it('keep what comes in apart from what leaves', () => {
    const facts = factsOf([
      sent({ amount: usdOf(300) }),
      deposited({ amount: usdOf(20_000) }),
    ])
    expect(roomToDeposit(facts).now).toBe(usdOf(5_000))
    expect(roomToSend('USD', { ...facts, holdDays: 0 }, RICH).now).toBe(
      DAY_LIMIT - usdOf(300)
    )
  })

  it('name the month when it leaves less than the day, and wait for both', () => {
    // 45,000 three weeks ago, and 5,000 an hour ago: neither window has room
    // for more than the other lets through
    const facts = factsOf([
      sent({ amount: usdOf(45_000), createdAt: ago(21 * DAY_MS) }),
      sent({ amount: usdOf(5_000) }),
    ])
    expect(roomToSend('USD', facts, RICH)).toEqual({
      now: 0n,
      stop: 'LIMIT_30_DAYS',
      next: { at: new Date(NOW.getTime() + 9 * DAY_MS), more: DAY_LIMIT },
    })
  })
})

describe('a customer whose level changes', () => {
  const verifiedAt = new Date(
    NOW.getTime() - NEW_LEVEL_DAYS * DAY_MS + 2 * HOUR_MS
  )
  const used = [sent({ amount: usdOf(2_000) })]

  it('has the higher limit from the very moment', () => {
    const facts = factsOf(used, { customer: { verifiedAt, setLevel: null } })
    const turns = new Date(NOW.getTime() + 2 * HOUR_MS)
    expect(roomToSend('USD', facts, RICH)).toEqual({
      now: 0n,
      stop: 'LIMIT_24_HOURS',
      // What was asked for as a new customer still counts
      next: { at: turns, more: usdOf(8_000) },
    })
    const at = (now: Date) => roomToSend('USD', { ...facts, now }, RICH).now
    expect(at(new Date(turns.getTime() - 1))).toBe(0n)
    expect(at(turns)).toBe(usdOf(8_000))
  })

  it('stays where staff put them', () => {
    const raised = factsOf(used, {
      customer: { verifiedAt, setLevel: 'raised' },
    })
    expect(roomToSend('USD', raised, RICH).now).toBe(usdOf(48_000))
    const lowered = factsOf(used, {
      customer: { verifiedAt: ago(400 * DAY_MS), setLevel: 'new' },
    })
    expect(roomToSend('USD', lowered, RICH).now).toBe(0n)
  })
})

describe('money the bank can still take back', () => {
  const facts = factsOf([deposited({ amount: usdOf(500) })])

  it('stays, and the rest may leave', () => {
    expect(roomToSend('USD', facts, holding(1_442_74n))).toEqual({
      now: 942_74n,
      stop: 'DEPOSIT_NOT_CLEARED',
      next: {
        at: new Date(NOW.getTime() - HOUR_MS + HOLD_DAYS * DAY_MS),
        more: usdOf(500),
      },
    })
  })

  it('is covered by dollars and ACUSD together, whichever leaves', () => {
    const both = holding(usdOf(300), acusdOf(300))
    expect(roomToSend('USD', facts, both).now).toBe(usdOf(100))
    expect(roomToSend('ACUSD', facts, both).now).toBe(acusdOf(100))
    expect(roomToSend('USD', facts, holding(usdOf(300), acusdOf(500)))).toEqual(
      { now: usdOf(300), stop: 'BALANCE', next: null }
    )
  })

  it('leaves nothing, and not less than nothing, once shares were bought with it', () => {
    expect(roomToSend('USD', facts, holding(usdOf(50)))).toMatchObject({
      now: 0n,
      stop: 'DEPOSIT_NOT_CLEARED',
      next: { more: usdOf(50) },
    })
  })

  it('may leave on the very millisecond the hold ends', () => {
    const at = (age: number) =>
      roomToSend(
        'USD',
        factsOf([deposited({ amount: usdOf(500), settledAt: ago(age) })]),
        holding(usdOf(500))
      ).now
    expect(at(HOLD_DAYS * DAY_MS - 1)).toBe(0n)
    expect(at(HOLD_DAYS * DAY_MS)).toBe(usdOf(500))
  })

  it('is counted from when it arrived, however long it was on its way', () => {
    const late = deposited({
      amount: usdOf(500),
      createdAt: ago(40 * DAY_MS),
      settledAt: ago(HOUR_MS),
    })
    expect(roomToSend('USD', factsOf([late]), holding(usdOf(500))).now).toBe(0n)
  })

  it('can be turned off', () => {
    const off = { ...facts, holdDays: 0 }
    expect(roomToSend('USD', off, holding(usdOf(500))).now).toBe(usdOf(500))
    expect(heldDeposits(off, holding(usdOf(500))).amount).toBe(0n)
  })

  it('does not count while it is on its way, since it is not in the balance', () => {
    const underWay = factsOf([
      deposited({ amount: usdOf(500), state: 'pending', settledAt: null }),
      deposited({ amount: usdOf(70), state: 'created', settledAt: null }),
    ])
    expect(
      roomToSend('USD', underWay, holding(usdOf(200), 0n, usdOf(500))).now
    ).toBe(usdOf(200))
    // The ledger has settled it, and the run that did was lost
    expect(roomToSend('USD', underWay, holding(usdOf(700)))).toEqual({
      now: usdOf(200),
      stop: 'DEPOSIT_NOT_CLEARED',
      next: null,
    })
  })

  it('is owed for as long as nobody settled a return it could not cover', () => {
    const taken = factsOf([
      deposited({
        amount: usdOf(500),
        state: 'parked',
        parkedFrom: 'settled',
        settledAt: ago(50 * DAY_MS),
      }),
    ])
    expect(roomToSend('USD', taken, holding(usdOf(800)))).toEqual({
      now: usdOf(300),
      stop: 'DEPOSIT_NOT_CLEARED',
      next: null,
    })
    expect(heldDeposits(taken, holding(usdOf(800)))).toEqual({
      amount: 500_000000n,
      clearAt: null,
    })
  })
})

describe('money from a sale', () => {
  const settles = (hours: number) => ago(-hours * HOUR_MS)

  it('stays until the broker pays, and the rest may leave', () => {
    const facts = factsOf([], { sales: [sold(300, 28)] })
    expect(roomToSend('USD', facts, holding(usdOf(1_242)))).toEqual({
      now: usdOf(942),
      stop: 'SALE_NOT_SETTLED',
      next: { at: settles(28), more: usdOf(300) },
    })
    expect(unsettledSales(facts)).toEqual({
      amount: 300_000000n,
      settlesAt: settles(28),
    })
  })

  it('may leave on the very millisecond it settles', () => {
    const facts = factsOf([], { sales: [sold(300, 0)] })
    expect(roomToSend('USD', facts, holding(usdOf(300))).now).toBe(usdOf(300))
    expect(unsettledSales(facts)).toEqual({ amount: 0n, settlesAt: null })
    const [{ amount }] = facts.sales
    const sooner = { sales: [{ amount, settlesAt: new Date(+NOW + 1) }] }
    expect(
      roomToSend('USD', factsOf([], sooner), holding(usdOf(300))).now
    ).toBe(0n)
  })

  it('is not in the dollars a bank can pay out, whatever ACUSD there is', () => {
    const facts = factsOf([], { sales: [sold(300, 28)] })
    const has = holding(usdOf(300), acusdOf(2_000))
    expect(roomToSend('USD', facts, has)).toEqual({
      now: 0n,
      stop: 'SALE_NOT_SETTLED',
      next: { at: settles(28), more: usdOf(300) },
    })
    // The ACUSD was there before
    expect(roomToSend('ACUSD', facts, has).now).toBe(acusdOf(2_000))
  })

  it('does not leave as ACUSD either', () => {
    const facts = factsOf([], { sales: [sold(300, 28)] })
    // 200 of it was turned into ACUSD
    const has = holding(usdOf(100), acusdOf(2_200))
    expect(roomToSend('USD', facts, has).now).toBe(0n)
    expect(roomToSend('ACUSD', facts, has)).toEqual({
      now: acusdOf(2_000),
      stop: 'SALE_NOT_SETTLED',
      next: { at: settles(28), more: acusdOf(200) },
    })
  })

  it('leaves what is left of it, once other shares were bought with some', () => {
    const facts = factsOf([], { sales: [sold(300, 28)] })
    expect(roomToSend('USD', facts, holding(usdOf(100)))).toEqual({
      now: 0n,
      stop: 'SALE_NOT_SETTLED',
      next: { at: settles(28), more: usdOf(100) },
    })
    // With all of it there is nothing to send, and nothing to wait for
    expect(roomToSend('USD', facts, holding(0n))).toEqual({
      now: 0n,
      stop: 'BALANCE',
      next: null,
    })
  })

  it('stays beside a deposit, and is named after what is over first', () => {
    // The deposit arrived 4 days and 20 hours ago, or an hour ago
    const older = deposited({
      amount: usdOf(500),
      settledAt: ago(4 * DAY_MS + 20 * HOUR_MS),
    })
    const newer = deposited({ amount: usdOf(500) })
    const has = holding(usdOf(1_000))
    const sales = [sold(300, 28)]
    expect(roomToSend('USD', factsOf([older], { sales }), has)).toEqual({
      now: usdOf(200),
      stop: 'DEPOSIT_NOT_CLEARED',
      next: { at: settles(4), more: usdOf(500) },
    })
    expect(roomToSend('USD', factsOf([newer], { sales }), has)).toEqual({
      now: usdOf(200),
      stop: 'SALE_NOT_SETTLED',
      next: { at: settles(28), more: usdOf(300) },
    })
  })
})

// The rules worked out again the long way, for one moment at a time
function byHand(
  asset: 'USD' | 'ACUSD',
  facts: RoomFacts,
  holdings: Holdings,
  at: number
): bigint {
  const dollars = (one: { asset: string; amount: bigint }) =>
    one.asset === 'USD' ? one.amount * 10_000n : one.amount
  if (facts.recoveryHoldUntil && at < facts.recoveryHoldUntil.getTime()) {
    return 0n
  }
  const { verifiedAt, setLevel } = facts.customer
  let level: LimitLevel = 'new'
  if (setLevel) level = setLevel
  else if (verifiedAt && at - verifiedAt.getTime() >= 30 * 24 * HOUR_MS) {
    level = 'standard'
  }
  let day = 0n
  let month = 0n
  let stays = 0n
  let onItsWay = 0n
  for (const one of facts.transfers) {
    if (['failed', 'rejected', 'returned'].includes(one.state)) continue
    const age = at - one.createdAt.getTime()
    if (one.kind === 'withdrawal') {
      if (age < 24 * HOUR_MS) day += dollars(one)
      if (age < 720 * HOUR_MS) month += dollars(one)
    } else if (one.settledAt) {
      const lies = at - one.settledAt.getTime()
      if (one.parkedFrom === 'settled' || lies < facts.holdDays * DAY_MS) {
        stays += dollars(one)
      }
    } else if (one.state !== 'created' && one.parkedFrom !== 'created') {
      onItsWay += dollars(one)
    }
  }
  const pending = holdings.usd.pending * 10_000n
  if (onItsWay > pending) stays += onItsWay - pending
  if (facts.holdDays === 0) stays = 0n
  let unpaid = 0n
  for (const { amount, settlesAt } of facts.sales) {
    if (at < settlesAt.getTime()) unpaid += amount * 10_000n
  }
  const usd = holdings.usd.available * 10_000n
  const all = usd + holdings.acusd.available
  const sums = [
    asset === 'USD' ? usd : holdings.acusd.available,
    LEVEL_LIMITS[level].withdrawal.day - day,
    LEVEL_LIMITS[level].withdrawal.month - month,
    all - stays - unpaid,
  ]
  if (asset === 'USD') sums.push(usd - unpaid)
  let room = sums[0]
  for (const sum of sums) if (sum < room) room = sum
  if (room < 0n) return 0n
  return asset === 'USD' ? room / 10_000n : room
}

const HOLD_MS = HOLD_DAYS * DAY_MS
// Mostly on an edge of a window, where a mistake would be
const age = fc.oneof(
  fc
    .tuple(
      fc.constantFrom(0, DAY_MS, 30 * DAY_MS, HOLD_MS),
      fc.integer({ min: -2, max: 2 })
    )
    .map(([edge, off]) => edge + off),
  fc.integer({ min: -HOUR_MS, max: 35 * DAY_MS })
)
const transfer = (kinds: ('deposit' | 'withdrawal')[]) =>
  fc
    .record({
      kind: fc.constantFrom(...kinds),
      onChain: fc.boolean(),
      cents: fc.bigInt({ min: 1n, max: 6_000_00n }),
      created: age,
      settled: age,
      pick: fc.nat(),
    })
    .map(({ kind, onChain, cents, created, settled, pick }): RoomTransfer => {
      const states = STATES_BY_KIND[kind] as readonly TransferState[]
      const state = states[pick % states.length]
      const chain = kind === 'withdrawal' && onChain
      const parkedFrom =
        state !== 'parked'
          ? null
          : kind === 'withdrawal'
            ? 'submitting'
            : (['created', 'submitted', 'pending', 'settled'] as const)[
                pick % 4
              ]
      return {
        kind,
        asset: chain ? 'ACUSD' : 'USD',
        amount: chain ? cents * 10_000n + BigInt(pick % 10_000) : cents,
        state,
        parkedFrom,
        createdAt: ago(created),
        settledAt:
          state === 'settled' || parkedFrom === 'settled' ? ago(settled) : null,
      }
    })
const facts = fc.record({
  transfers: fc.array(transfer(['deposit', 'withdrawal']), { maxLength: 14 }),
  sales: fc.array(
    fc.record({
      amount: fc.bigInt({ min: 0n, max: 6_000_00n }),
      // Mostly about now, and up to a long weekend away
      settlesAt: fc
        .oneof(
          fc.integer({ min: -2, max: 2 }),
          fc.integer({ min: -DAY_MS, max: 4 * DAY_MS })
        )
        .map((ms) => ago(-ms)),
    }),
    { maxLength: 4 }
  ),
  now: fc.constant(NOW),
  holdDays: fc.constantFrom(0, HOLD_DAYS),
  // Over, about to be over, or still on
  recoveryHoldUntil: fc.option(
    fc.integer({ min: -2, max: DAY_MS }).map((ms) => ago(-ms))
  ),
  customer: fc.record({
    verifiedAt: age.map(ago),
    setLevel: fc.constantFrom(null, null, ...LIMIT_LEVELS),
  }),
})
const holdings = fc
  .tuple(
    fc.bigInt({ min: 0n, max: 60_000_00n }),
    fc.bigInt({ min: 0n, max: 60_000_000000n }),
    fc.bigInt({ min: 0n, max: 8_000_00n })
  )
  .map(([usd, acusd, pending]) => holding(usd, acusd, pending))
const asset = fc.constantFrom('USD' as const, 'ACUSD' as const)

describe('the hold after a recovery', () => {
  const until = ago(-20 * HOUR_MS)

  it('lets nothing leave until it is over, and then all there was', () => {
    const facts = factsOf([], { recoveryHoldUntil: until })
    const has = holding(usdOf(300))
    expect(roomToSend('USD', facts, has)).toEqual({
      now: 0n,
      stop: 'RECOVERY_HOLD',
      next: { at: until, more: usdOf(300) },
    })
    expect(roomToSend('USD', { ...facts, now: until }, has).now).toBe(
      usdOf(300)
    )
  })

  it('lets money in as before', () => {
    expect(roomToDeposit(factsOf([], { recoveryHoldUntil: until }))).toEqual(
      roomToDeposit(factsOf([]))
    )
  })

  it('is what is said when a limit is used up as well', () => {
    const facts = factsOf([sent({ amount: DAY_LIMIT })], {
      recoveryHoldUntil: until,
    })
    expect(roomToSend('USD', facts, RICH).stop).toBe('RECOVERY_HOLD')
    // Nobody is told that they have to wait for money they do not have
    expect(roomToSend('USD', facts, holding(0n)).stop).toBe('BALANCE')
  })
})

describe('the room, over any transfers', () => {
  it('is named after what still holds it in the last moment before more may leave', () => {
    let looked = 0
    fc.assert(
      fc.property(facts, holdings, asset, (facts, holdings, asset) => {
        // While a recovery is on, that is the reason whatever else there is
        const usual = { ...facts, recoveryHoldUntil: null }
        const { stop, next } = roomToSend(asset, usual, holdings)
        if (!next) return
        const before = { ...usual, now: new Date(next.at.getTime() - 1) }
        if (stop === 'SALE_NOT_SETTLED') {
          expect(unsettledSales(before).amount).toBeGreaterThan(0n)
        } else if (stop === 'DEPOSIT_NOT_CLEARED') {
          expect(heldDeposits(before, holdings).amount).toBeGreaterThan(0n)
        } else {
          return
        }
        looked += 1
      }),
      { numRuns: 4_000 }
    )
    expect(looked).toBeGreaterThan(100)
  })

  it('is what the rules come to by hand, now and at every later moment', () => {
    fc.assert(
      fc.property(facts, holdings, asset, (facts, holdings, asset) => {
        const room = roomToSend(asset, facts, holdings)
        const now = NOW.getTime()
        const at = (time: number) => byHand(asset, facts, holdings, time)
        expect(room.now).toBe(at(now))

        // The rules can only change their mind at one of these moments
        const moments = [
          facts.customer.verifiedAt.getTime() + 30 * DAY_MS,
          facts.recoveryHoldUntil?.getTime() ?? now,
          ...facts.transfers.flatMap(({ createdAt, settledAt }) => [
            createdAt.getTime() + DAY_MS,
            createdAt.getTime() + 30 * DAY_MS,
            (settledAt?.getTime() ?? now) + HOLD_MS,
          ]),
          ...facts.sales.map(({ settlesAt }) => settlesAt.getTime()),
        ]
          .flatMap((moment) => [moment - 1, moment])
          .filter((moment) => moment > now)
          .sort((a, b) => a - b)
        const first = moments.find((moment) => at(moment) !== room.now)
        expect(room.next?.at.getTime()).toBe(first)
        if (room.next) {
          expect(room.next.more).toBeGreaterThan(0n)
          expect(room.now + room.next.more).toBe(at(first!))
        }
      }),
      { numRuns: 2_000 }
    )
  })

  it('takes a transfer of all of it and then has none left', () => {
    fc.assert(
      fc.property(facts, holdings, asset, (facts, holdings, asset) => {
        const { now } = roomToSend(asset, facts, holdings)
        fc.pre(now > 0n)
        const has = {
          usd: { ...holdings.usd },
          acusd: { ...holdings.acusd },
        }
        // The ledger sets the amount aside with the transfer
        if (asset === 'USD') has.usd.available -= now
        else has.acusd.available -= now
        const after = [
          ...facts.transfers,
          sent({ asset, amount: now, state: 'created', createdAt: NOW }),
        ]
        expect(roomToSend(asset, { ...facts, transfers: after }, has).now).toBe(
          0n
        )
      })
    )
  })

  it('is not changed by transfers that have failed, were rejected or came back', () => {
    fc.assert(
      fc.property(facts, holdings, (facts, holdings) => {
        const open = facts.transfers.filter(
          ({ state }) => !isClosedState(state)
        )
        expect(
          roomToSend('USD', { ...facts, transfers: open }, holdings)
        ).toEqual(roomToSend('USD', facts, holdings))
        expect(roomToDeposit({ ...facts, transfers: open })).toEqual(
          roomToDeposit(facts)
        )
      })
    )
  })
})

describe('a customer who asks for all they may, again and again', () => {
  // Any time may pass between two steps
  const steps = fc.array(
    fc.record({
      wait: fc.oneof(fc.nat(HOUR_MS), fc.nat(9 * DAY_MS)),
      act: fc.constantFrom('send', 'send', 'deposit', 'convert', 'bankReturn'),
      cents: fc.bigInt({ min: 1n, max: 9_000_00n }),
      pick: fc.nat(),
    }),
    { minLength: 1, maxLength: 40 }
  )

  it('never gets more out than a window allows, and covers every return in the hold', () => {
    fc.assert(
      fc.property(steps, fc.nat(35 * DAY_MS), (steps, verified) => {
        const customer = { verifiedAt: ago(verified), setLevel: null }
        const transfers: RoomTransfer[] = []
        const has = holding(usdOf(3_000), acusdOf(3_000))
        let time = NOW.getTime()
        for (const { wait, act, cents, pick } of steps) {
          time += wait
          const now = new Date(time)
          const facts = factsOf(transfers, { now, customer })
          if (act === 'deposit') {
            if (cents > roomToDeposit(facts).now) continue
            transfers.push(
              deposited({ amount: cents, createdAt: now, settledAt: now })
            )
            has.usd.available += cents
          } else if (act === 'convert') {
            // One way and back, as a mint and a burn do
            const some = cents < has.usd.available ? cents : has.usd.available
            has.usd.available -= some
            has.acusd.available += some * 10_000n
          } else if (act === 'send') {
            const asset = pick % 2 ? 'USD' : 'ACUSD'
            const { now: most } = roomToSend(asset, facts, has)
            const amount = pick % 3 ? most : most / 2n
            if (amount === 0n) continue
            transfers.push(sent({ asset, amount, createdAt: now }))
            if (asset === 'USD') has.usd.available -= amount
            else has.acusd.available -= amount
          } else {
            const open = transfers.filter(
              ({ kind, state, settledAt }) =>
                kind === 'deposit' &&
                state === 'settled' &&
                time - settledAt!.getTime() < HOLD_MS
            )
            const back = open[pick % (open.length || 1)]
            if (!back) continue
            // The money is there, in one of the two
            const all = has.usd.available * 10_000n + has.acusd.available
            expect(all).toBeGreaterThanOrEqual(back.amount * 10_000n)
            const turned =
              back.amount > has.usd.available
                ? back.amount - has.usd.available
                : 0n
            has.acusd.available -= turned * 10_000n
            has.usd.available += turned - back.amount
            back.state = 'returned'
          }
          for (const window of ['day', 'month'] as const) {
            for (const kind of ['withdrawal', 'deposit'] as const) {
              const { used, limit } = limitUse(kind, window, {
                ...facts,
                transfers,
              })
              expect(used).toBeLessThanOrEqual(limit)
            }
          }
        }
      }),
      { numRuns: 500 }
    )
  })
})

describe('the levels', () => {
  it('each let through at least what the one below does', () => {
    LIMIT_LEVELS.slice(1).forEach((level, index) => {
      const below = LEVEL_LIMITS[LIMIT_LEVELS[index]]
      for (const kind of ['withdrawal', 'deposit'] as const) {
        for (const window of ['day', 'month'] as const) {
          expect(LEVEL_LIMITS[level][kind][window]).toBeGreaterThanOrEqual(
            below[kind][window]
          )
        }
      }
    })
  })
})
