import { describe, expect, it } from 'vitest'

import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { PERSONAS } from '~domain/demo/personas'
import { simulatedPrice } from '~domain/market/walk'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { DAY_MS } from '~domain/reconciliation/statement'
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

// The plan of the demo world, without a database: when its stretches
// happen, which of its amounts end in a mock provider's magic digits,
// and which limit prices fill. src/server/demo/reset.integration.test.ts
// builds it and checks what comes out.

const now = new Date('2026-12-03T04:00:00.000Z')

describe('the world clock', () => {
  it('moves forward and never back', () => {
    const clock = new WorldClock(now)
    clock.advance(35_000)
    expect(clock.now).toEqual(new Date(now.getTime() + 35_000))
    expect(() => clock.moveTo(now)).toThrow('only moves forward')
  })

  it('waits a round of the mock delay and 5 seconds, and never less than 35 seconds', () => {
    expect(worldStepMs(20)).toBe(35_000)
    expect(worldStepMs(0)).toBe(35_000)
    expect(worldStepMs(60)).toBe(65_000)
  })
})

describe('worldTimeline', () => {
  it.each([0, 20, 600, 3600])(
    'ends before now, keeps the stretches in order, and leaves the stuck records past their polling age, with a mock delay of %i seconds',
    (settle) => {
      const step = worldStepMs(settle)
      const { cleanDay, longAgo, dayAgo, recent } = worldTimeline(now, step)
      // The last of the five rounds after the start ends before now
      expect(recent.getTime() + 5 * step).toBeLessThan(now.getTime())
      expect(longAgo < dayAgo && dayAgo < recent).toBe(true)
      // More than a day apart, so on different days whatever the hour,
      // also for what the bank books after its delay
      expect(longAgo.getTime() - (cleanDay.getTime() + step)).toBeGreaterThan(
        DAY_MS - 60_000
      )
      // The stuck order is placed a round after stretch A starts, and
      // is past its polling age at every round of stretch C
      expect(recent.getTime() - (longAgo.getTime() + step)).toBeGreaterThan(
        ORDER_POLLING_MAX_AGE_MS
      )
      // The stuck conversion is past its polling age too
      expect(recent.getTime() - dayAgo.getTime()).toBeGreaterThan(
        CONVERSION_POLLING_MAX_AGE_MS
      )
    }
  )
})

describe('the amounts of the world', () => {
  const rails = (cents: bigint) => railsOutcomes.outcomeOf(cents)
  const books = (cents: bigint) => statementOutcomes.outcomeOf(cents)
  const review = (amount: bigint, scale: number) =>
    screeningMagicAmountsFor(scale).outcomeOf(amount)

  it('end in the magic digits the stories need at the mock providers', () => {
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
    ]) {
      expect(issuerOutcomes.outcomeOf(cents)).toBeNull()
    }
    for (const { quantity } of [
      ...JORDAN_STORY.filledBuys,
      JORDAN_STORY.openBuy,
      QUEUE_STORIES.elena.stuckBuy,
    ]) {
      expect(brokerOutcomes.outcomeOf(quantity)).toBeNull()
    }
    // Nor do the payouts the provider is down for, at screening
    expect(review(JORDAN_STORY.parkedWithdrawal, 2)).toBeNull()
    expect(review(QUEUE_STORIES.kofi.send, 6)).toBeNull()
  })

  it('sends Kofi Mensah to an address of his own that screening clears', () => {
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
