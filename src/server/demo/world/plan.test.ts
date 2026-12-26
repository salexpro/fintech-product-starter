import { describe, expect, it } from 'vitest'

import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import {
  checkDemoConversion,
  checkDemoDeposit,
  checkDemoOrder,
  checkDemoWithdrawal,
} from '~domain/demo/limits'
import { PERSONAS } from '~domain/demo/personas'
import { priceBand, simulatedPrice } from '~domain/market/walk'
import {
  ORDER_POLLING_MAX_AGE_MS,
  orderNotional,
  worstPriceFor,
} from '~domain/orders/limits'
import { DAY_MS, utcDayStart } from '~domain/reconciliation/statement'
import { checkAddress } from '~domain/transfers/destinations'
import { brokerOutcomes } from '~server/providers/broker/outcomes'
import { custodyOutcomes } from '~server/providers/custody/mock'
import { issuerOutcomes } from '~server/providers/issuer/outcomes'
import { railsOutcomes } from '~server/providers/rails/mock'
import {
  screeningMagicAmountsFor,
  watchedCounterparty,
} from '~server/providers/screening/mock'

import { statementOutcomes } from '~server/providers/statements'

import { worldTimeline } from './build'
import {
  DANA_DEPOSIT,
  fillingLimit,
  JORDAN_STORY,
  KOFI_WALLET,
  neverFillingLimit,
  QUEUE_STORIES,
  WORLD_CUSTOMERS,
} from './cast'
import { EXPECTED_STATES, WORLD_CUSTOMER_USER_IDS } from './check'
import { WorldClock, worldStepMs } from './drive'
import { PAST_PEOPLE, pastActs, type PastPerson } from './past'

// The plan of the demo world, without a database: when its stretches
// happen, what its past says, which of its amounts end in a mock
// provider's magic digits, and which limit prices fill.
// src/server/demo/reset.integration.test.ts builds it and checks what
// comes out.

const now = new Date('2026-12-03T04:00:00.000Z')
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

describe('the world clock', () => {
  it('moves forward and never back', () => {
    const clock = new WorldClock(now)
    clock.advance(35_000)
    expect(clock.now).toEqual(new Date(now.getTime() + 35_000))
    expect(() => clock.moveTo(now)).toThrow('only moves forward')
  })

  it('moves on by a moment that is never the same twice in a row, whenever somebody has done something', () => {
    const clock = new WorldClock(now)
    const pauses = Array.from({ length: 20 }, () => {
      const before = clock.now
      clock.pause()
      return clock.now.getTime() - before.getTime()
    })
    pauses.forEach((pause, index) => {
      expect(pause).toBeGreaterThan(0)
      expect(pause).toBeLessThan(MINUTE)
      expect(pause).not.toBe(pauses[index - 1])
    })
  })

  it('waits a round of the mock delay and 5 seconds, and never less than 35 seconds', () => {
    expect(worldStepMs(20)).toBe(35_000)
    expect(worldStepMs(0)).toBe(35_000)
    expect(worldStepMs(60)).toBe(65_000)
  })
})

describe('worldTimeline', () => {
  // Every hour of a week, so every weekday and both sides of midnight
  const moments = Array.from(
    { length: 7 * 24 },
    (_, hour) => new Date(now.getTime() + hour * HOUR + 59_999)
  )

  it.each([0, 20, 600, 3600])(
    'ends before now, keeps the stretches in order, and leaves the stuck records past their polling age, with a mock delay of %i seconds',
    (settle) => {
      const step = worldStepMs(settle)
      for (const at of moments) {
        const { cleanDay, longAgo, dayAgo, recent, roundMs } = worldTimeline(
          at,
          step
        )
        // The two rounds after the start end before now, with four minutes
        // for everything people do in them and one to spare. What the world
        // takes of that is in past.integration.test.ts.
        expect(
          at.getTime() - (recent.getTime() + 2 * roundMs)
        ).toBeGreaterThanOrEqual(5 * MINUTE)
        expect(roundMs).toBeGreaterThanOrEqual(step)
        // The day before the breaks, whole: also for what the bank books
        // after its delay
        expect(utcDayStart(longAgo).getTime()).toBe(
          utcDayStart(cleanDay).getTime() + DAY_MS
        )
        expect(cleanDay.getTime() + step + 2 * HOUR).toBeLessThan(
          utcDayStart(longAgo).getTime()
        )
        // The stuck order is placed a round after stretch A starts, and
        // is past its polling age at every round of stretch C
        expect(longAgo.getTime() + step).toBeLessThan(dayAgo.getTime())
        expect(recent.getTime() - (longAgo.getTime() + step)).toBeGreaterThan(
          ORDER_POLLING_MAX_AGE_MS
        )
        // The stuck conversion is past its polling age too
        expect(recent.getTime() - dayAgo.getTime()).toBeGreaterThan(
          CONVERSION_POLLING_MAX_AGE_MS
        )
      }
    }
  )

  it('has the past end on a Friday, whatever day it is, with everybody there before it begins', () => {
    for (const at of moments) {
      const { opened, lastFriday, cleanDay } = worldTimeline(at)
      expect(lastFriday.getUTCDay()).toBe(5)
      const daysBetween =
        (utcDayStart(cleanDay).getTime() - lastFriday.getTime()) / DAY_MS
      expect(daysBetween).toBeGreaterThanOrEqual(1)
      expect(daysBetween).toBeLessThanOrEqual(7)
      const [first] = pastActs(lastFriday)
      // One account a day for the made-up customers who were there before
      expect(first.at.getTime() - opened.getTime()).toBeGreaterThan(
        WORLD_CUSTOMERS.length * DAY_MS
      )
      // A chart of three months begins with something in it
      expect(at.getTime() - first.at.getTime()).toBeGreaterThan(93 * DAY_MS)
    }
  })
})

/** Every act of the past, with who did it, the oldest first. */
const acts = pastActs(worldTimeline(now).lastFriday)
const actsOf = (who: PastPerson) => acts.filter((entry) => entry.who === who)

describe('the past', () => {
  it('happens at the hours people keep: by day, off the full minute, and less on weekends', () => {
    for (const { at } of acts) {
      expect(at.getUTCHours()).toBeGreaterThanOrEqual(12)
      expect(at.getUTCHours()).toBeLessThan(22)
      expect(at.getUTCMinutes()).not.toBe(0)
      expect(at.getUTCSeconds()).not.toBe(0)
    }
    const onWeekends = acts.filter(({ at }) => [0, 6].includes(at.getUTCDay()))
    expect(onWeekends.length).toBeGreaterThan(0)
    // Two days of seven would have 28 in a hundred
    expect(onWeekends.length / acts.length).toBeLessThan(0.2)
  })

  it('has a payday every second Friday, and weeks with nothing', () => {
    const jordan = actsOf('jordan')
    const pay = jordan.filter(
      ({ act }) => act.do === 'deposit' && act.amount % 100n !== 0n
    )
    const paydays = pay.filter(({ at }) => at.getUTCDay() === 5)
    expect(paydays).toHaveLength(7)
    paydays.slice(1).forEach(({ at }, index) => {
      expect(
        utcDayStart(at).getTime() - utcDayStart(paydays[index].at).getTime()
      ).toBe(14 * DAY_MS)
    })

    // From Monday to Sunday. The epoch began on a Thursday
    const weekOf = ({ at }: { at: Date }) =>
      Math.floor((at.getTime() / DAY_MS + 3) / 7)
    const weeks = new Set(jordan.map(weekOf))
    const all = weekOf(jordan.at(-1)!) - weekOf(jordan[0]) + 1
    expect(all - weeks.size).toBe(2)
  })

  it('leaves days between what one person does, so nothing waits for a slow mock', () => {
    for (const who of PAST_PEOPLE) {
      const mine = actsOf(who)
      mine.slice(1).forEach(({ at }, index) => {
        // An hour of delay, and the hour the bank can send it back in
        expect(at.getTime() - mine[index].at.getTime()).toBeGreaterThan(
          3 * HOUR
        )
      })
    }
  })

  it('asks for nothing the demo would refuse a visitor', () => {
    for (const { act } of acts) {
      switch (act.do) {
        case 'deposit':
          expect(checkDemoDeposit(act.amount)).toEqual({ ok: true })
          break
        case 'withdraw':
          expect(checkDemoWithdrawal('USD', act.amount)).toEqual({ ok: true })
          break
        case 'send':
          expect(checkDemoWithdrawal('ACUSD', act.amount)).toEqual({ ok: true })
          break
        case 'order':
          expect(checkDemoOrder(act.quantity)).toEqual({ ok: true })
          break
        default:
          expect(checkDemoConversion(act.usdAmount)).toEqual({ ok: true })
      }
    }
  })

  // Prices follow the clock of the night. An act that found too little
  // would stop that night's reset
  it('has the money and the shares for every act, whatever the market does', () => {
    for (const who of PAST_PEOPLE) {
      const held: Record<string, bigint> = { USD: 0n, ACUSD: 0n }
      const move = (asset: string, by: bigint) => {
        held[asset] = (held[asset] ?? 0n) + by
        expect(held[asset], `${asset} of ${who}`).toBeGreaterThanOrEqual(0n)
      }
      for (const { act } of actsOf(who)) {
        switch (act.do) {
          case 'deposit':
            if (act.ends === 'settled') move('USD', act.amount)
            break
          case 'withdraw':
            move('USD', -act.amount)
            break
          case 'send':
            move('ACUSD', -act.amount)
            break
          case 'mint':
            move('USD', -act.usdAmount)
            move('ACUSD', act.usdAmount * 10_000n)
            break
          case 'burn':
            move('ACUSD', -act.usdAmount * 10_000n)
            move('USD', act.usdAmount)
            break
          case 'order': {
            // Bought at the highest price there is and sold at the lowest,
            // with the buffer of a market order on top
            const { side, symbol, quantity } = act
            const { low, high } = priceBand(symbol)
            const price = side === 'buy' ? high : low
            const amount = orderNotional(side, {
              symbol,
              quantity,
              price: worstPriceFor({
                side,
                type: 'market',
                quotePrice: price,
                limitPrice: null,
              }),
            })
            if (act.ends !== 'filled') {
              // Set aside, and given back
              move('USD', -amount)
              move('USD', amount)
              break
            }
            const sign = side === 'buy' ? 1n : -1n
            move('USD', -sign * amount)
            move(symbol, sign * quantity)
          }
        }
      }
    }
  })
})

describe('the amounts of the world', () => {
  const rails = (cents: bigint) => railsOutcomes.outcomeOf(cents)
  const books = (cents: bigint) => statementOutcomes.outcomeOf(cents)
  const review = (amount: bigint, scale: number) =>
    screeningMagicAmountsFor(scale).outcomeOf(amount)

  it('end in the magic digits the stories need at the mock providers', () => {
    for (const { act } of acts) {
      if (act.do === 'deposit' && act.ends === 'returned') {
        expect(rails(act.amount)).toBe('returned')
      }
    }
    expect(rails(JORDAN_STORY.returnedDeposit)).toBe('returned')
    expect(rails(JORDAN_STORY.parkedWithdrawal)).toBe('down')
    expect(rails(QUEUE_STORIES.priya.lateReturnedDeposit)).toBe('returned_late')
    expect(review(QUEUE_STORIES.tomas.heldWithdrawal, 2)).toBe('review')
    expect(custodyOutcomes.outcomeOf(QUEUE_STORIES.kofi.send)).toBe('down')
    expect(books(QUEUE_STORIES.elena.depositWithFee)).toBe('fee_taken')
  })

  it('end in no magic digits anywhere else', () => {
    const dollars = [
      ...JORDAN_STORY.settledDeposits,
      JORDAN_STORY.settledWithdrawal,
      QUEUE_STORIES.tomas.deposit,
      QUEUE_STORIES.priya.withdrawal,
      QUEUE_STORIES.kofi.deposit,
      QUEUE_STORIES.elena.deposit,
      QUEUE_STORIES.ines.deposit,
      QUEUE_STORIES.ines.withdrawal,
      DANA_DEPOSIT,
      ...acts.flatMap(({ act }) =>
        (act.do === 'deposit' && act.ends === 'settled') ||
        act.do === 'withdraw'
          ? [act.amount]
          : []
      ),
    ]
    for (const cents of dollars) {
      expect(rails(cents)).toBeNull()
      expect(review(cents, 2)).toBeNull()
      expect(books(cents)).toBeNull()
    }
    expect(books(QUEUE_STORIES.priya.lateReturnedDeposit)).toBeNull()
    expect(rails(QUEUE_STORIES.elena.depositWithFee)).toBeNull()
    for (const cents of [
      JORDAN_STORY.mint,
      QUEUE_STORIES.kofi.mint,
      QUEUE_STORIES.elena.stuckMint,
      ...acts.flatMap(({ act }) =>
        act.do === 'mint' || act.do === 'burn' ? [act.usdAmount] : []
      ),
    ]) {
      expect(issuerOutcomes.outcomeOf(cents)).toBeNull()
    }
    for (const { act } of acts) {
      if (act.do !== 'send') continue
      expect(custodyOutcomes.outcomeOf(act.amount)).toBeNull()
      expect(review(act.amount, 6)).toBeNull()
    }
    for (const { quantity } of [
      ...JORDAN_STORY.filledBuys,
      JORDAN_STORY.openBuy,
      QUEUE_STORIES.elena.stuckBuy,
      ...acts.flatMap(({ act }) => (act.do === 'order' ? [act] : [])),
    ]) {
      expect(brokerOutcomes.outcomeOf(quantity)).toBeNull()
    }
    // Nor do the payouts the provider is down for, at screening
    expect(review(JORDAN_STORY.parkedWithdrawal, 2)).toBeNull()
    expect(review(QUEUE_STORIES.kofi.send, 6)).toBeNull()
  })

  it('sends for Kofi Mensah to an address that screening clears', () => {
    expect(checkAddress(KOFI_WALLET.address)).toMatchObject({ ok: true })
    expect(
      watchedCounterparty({
        kind: 'chain_address',
        reference: KOFI_WALLET.address,
      })
    ).toBeNull()
  })
})

describe('the limit prices of the world', () => {
  // Prices are a function of the symbol and a bucket of five seconds.
  // Every one of a long stretch of buckets is checked
  const buckets = Array.from({ length: 50_000 }, (_, index) => index * 37)

  it.each(['ACME', 'ORBT', 'NOVA'] as const)(
    'fill a buy at the top of the band at every price %s reaches, and never one below it',
    (symbol) => {
      const top = fillingLimit(symbol)
      const below = neverFillingLimit(symbol)
      for (const bucket of buckets) {
        const price = simulatedPrice(symbol, bucket)
        expect(price <= top).toBe(true)
        expect(price > below).toBe(true)
      }
    }
  )

  it('are what the stories use', () => {
    expect(JORDAN_STORY.filledBuys.map((order) => order.symbol)).toEqual([
      'ACME',
      'ORBT',
    ])
    expect(JORDAN_STORY.openBuy.symbol).toBe('NOVA')
    expect(QUEUE_STORIES.elena.stuckBuy.symbol).toBe('NOVA')
  })
})

describe('the people of the world', () => {
  it('are made up, cannot be personas, and use addresses that reach nobody', () => {
    const personaIds = new Set(PERSONAS.map((persona) => persona.id))
    for (const person of WORLD_CUSTOMERS) {
      expect(personaIds.has(person.id)).toBe(false)
      expect(person.email).toMatch(/@example\.org$/)
    }
    expect(new Set(WORLD_CUSTOMERS.map((person) => person.id)).size).toBe(
      WORLD_CUSTOMERS.length
    )
  })

  it('each have a planned state, as do the customer personas', () => {
    expect(Object.keys(EXPECTED_STATES).sort()).toEqual(WORLD_CUSTOMER_USER_IDS)
  })
})
