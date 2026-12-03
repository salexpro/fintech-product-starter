import { describe, expect, it } from 'vitest'

import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { PERSONAS } from '~domain/demo/personas'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { checkAddress } from '~domain/transfers/destinations'
import { brokerOutcomes } from '~server/providers/broker/outcomes'
import { custodyOutcomes } from '~server/providers/custody/mock'
import { issuerOutcomes } from '~server/providers/issuer/outcomes'
import { railsOutcomes } from '~server/providers/rails/mock'
import {
  screeningMagicAmountsFor,
  watchedCounterparty,
} from '~server/providers/screening/mock'

import { worldTimeline } from './build'
import {
  JORDAN_STORY,
  KOFI_WALLET,
  QUEUE_STORIES,
  WORLD_CUSTOMERS,
} from './cast'
import { EXPECTED_STATES, WORLD_CUSTOMER_USER_IDS } from './check'
import { WorldClock, worldStepMs } from './drive'

// The plan of the demo world, without a database: when its stretches
// happen, and which of its amounts take a rare path at a mock provider.
// src/server/demo/reset.integration.test.ts builds it.

const now = new Date('2026-12-03T04:00:00.000Z')

describe('the world clock', () => {
  it('moves forward and never back', () => {
    const clock = new WorldClock(now)
    clock.advance(35_000)
    expect(clock.now).toEqual(new Date(now.getTime() + 35_000))
    expect(() => clock.moveTo(now)).toThrow('only moves forward')
  })

  it('waits long enough per round for every mock and for a late return', () => {
    expect(worldStepMs(20)).toBe(35_000)
    expect(worldStepMs(0)).toBe(35_000)
    expect(worldStepMs(60)).toBe(65_000)
  })
})

describe('worldTimeline', () => {
  it.each([0, 20, 600, 3600])(
    'puts every stretch in its place, with a mock delay of %i seconds',
    (settle) => {
      const step = worldStepMs(settle)
      const { longAgo, dayAgo, recent } = worldTimeline(now, step)
      // The last of the three rounds after the start ends before now
      expect(recent.getTime() + 3 * step).toBeLessThan(now.getTime())
      expect(longAgo < dayAgo && dayAgo < recent).toBe(true)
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
  const review = (amount: bigint, scale: number) =>
    screeningMagicAmountsFor(scale).outcomeOf(amount)

  it('take the rare paths the stories need at the mock providers', () => {
    expect(rails(JORDAN_STORY.returnedDeposit)).toBe('returned')
    expect(rails(JORDAN_STORY.parkedWithdrawal)).toBe('down')
    expect(rails(QUEUE_STORIES.priya.lateReturnedDeposit)).toBe('returned_late')
    expect(review(QUEUE_STORIES.tomas.heldWithdrawal, 2)).toBe('review')
    expect(custodyOutcomes.outcomeOf(QUEUE_STORIES.kofi.send)).toBe('down')
  })

  it('take the normal path everywhere else', () => {
    const dollars = [
      ...JORDAN_STORY.settledDeposits,
      JORDAN_STORY.settledWithdrawal,
      QUEUE_STORIES.tomas.deposit,
      QUEUE_STORIES.priya.withdrawal,
      QUEUE_STORIES.kofi.deposit,
      QUEUE_STORIES.elena.deposit,
      QUEUE_STORIES.ines.deposit,
      QUEUE_STORIES.ines.withdrawal,
    ]
    for (const cents of dollars) {
      expect(rails(cents)).toBeNull()
      expect(review(cents, 2)).toBeNull()
    }
    for (const cents of [
      JORDAN_STORY.mint,
      QUEUE_STORIES.kofi.mint,
      QUEUE_STORIES.elena.stuckMint,
    ]) {
      expect(issuerOutcomes.outcomeOf(cents)).toBeNull()
    }
    for (const { quantity } of [
      JORDAN_STORY.marketBuy,
      JORDAN_STORY.limitBuy,
      JORDAN_STORY.openBuy,
      QUEUE_STORIES.elena.stuckBuy,
    ]) {
      expect(brokerOutcomes.outcomeOf(quantity)).toBeNull()
    }
    // Screening clears the payouts that are meant to reach the bank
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

  it('each have a planned state, as do the two customer personas', () => {
    expect(Object.keys(EXPECTED_STATES).sort()).toEqual(WORLD_CUSTOMER_USER_IDS)
  })
})
