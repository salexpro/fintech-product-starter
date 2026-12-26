import { describe, expect, it } from 'vitest'

import { InvalidTransitionError } from '../shared/state-machine'
import {
  decideTravelRule,
  exchangeCheckDelaySeconds,
  OPEN_TRAVEL_RULE_STATES,
  TRAVEL_RULE_STATES,
  travelRuleMachine,
  type AddressAssessment,
  type TravelRuleFacts,
  type TravelRuleState,
} from './record'

const ALLOWED: Record<TravelRuleState, TravelRuleState[]> = {
  recorded: ['sent', 'satisfied', 'in_review', 'declined', 'cancelled'],
  sent: ['satisfied', 'declined', 'in_review', 'cancelled'],
  in_review: ['recorded', 'sent', 'satisfied', 'declined', 'cancelled'],
  satisfied: [],
  declined: [],
  cancelled: [],
}

describe('the machine', () => {
  it.each(
    TRAVEL_RULE_STATES.flatMap((from) =>
      TRAVEL_RULE_STATES.map((to) => [from, to] as const)
    )
  )('%s to %s is allowed or refused as planned', (from, to) => {
    const move = () => travelRuleMachine.assertTransition(from, to)
    if (ALLOWED[from].includes(to)) expect(move).not.toThrow()
    else expect(move).toThrow(InvalidTransitionError)
  })

  it('is open in every state it can still leave', () => {
    expect([...OPEN_TRAVEL_RULE_STATES]).toEqual(
      TRAVEL_RULE_STATES.filter((state) => !travelRuleMachine.isTerminal(state))
    )
  })
})

const thresholds = { exchangeFrom: 3_000n, controlFrom: 1_000n }
const unknown: AddressAssessment = { holderId: null, controlShown: true }
const harbor: TravelRuleFacts = {
  heldBy: 'provider',
  providerId: 'harbor',
  recipient: 'self',
}
const own: TravelRuleFacts = {
  heldBy: 'self_hosted',
  providerId: null,
  recipient: 'self',
}

const decide = (
  facts: TravelRuleFacts,
  amount: bigint,
  assessment: Partial<AddressAssessment> = {}
) =>
  decideTravelRule({
    facts,
    amount,
    thresholds,
    assessment: { ...unknown, ...assessment },
    listed: ['harbor'],
  })

const holdOnly = { outcome: 'satisfied', method: 'hold_only' }
const review = (reason: string) => ({ outcome: 'review', reason })

describe('decideTravelRule', () => {
  it('asks a person when the address belongs to someone else, whatever the amount', () => {
    for (const amount of [1n, 5_000n]) {
      expect(decide(own, amount, { holderId: 'harbor' })).toEqual(
        review('HOLDER_MISMATCH')
      )
      expect(decide(harbor, amount, { holderId: 'quarry' })).toEqual(
        review('HOLDER_MISMATCH')
      )
      expect(
        decide({ ...harbor, providerId: null }, amount, { holderId: 'harbor' })
      ).toEqual(review('HOLDER_MISMATCH'))
    }
  })

  it('goes on when the vendor confirms the provider the customer named', () => {
    expect(decide(harbor, 3_000n, { holderId: 'harbor' })).toEqual({
      outcome: 'exchange',
      providerId: 'harbor',
    })
  })

  it('exchanges with a provider exactly from the threshold on', () => {
    expect(decide(harbor, 2_999n)).toEqual(holdOnly)
    expect(decide(harbor, 3_000n)).toEqual({
      outcome: 'exchange',
      providerId: 'harbor',
    })
  })

  it('exchanges every amount with a threshold of zero', () => {
    expect(
      decideTravelRule({
        facts: harbor,
        amount: 1n,
        thresholds: { ...thresholds, exchangeFrom: 0n },
        assessment: unknown,
        listed: ['harbor'],
      })
    ).toMatchObject({ outcome: 'exchange' })
  })

  it('asks a person about a provider that cannot be reached', () => {
    expect(decide({ ...harbor, providerId: null }, 3_000n)).toEqual(
      review('PROVIDER_NOT_REACHABLE')
    )
    expect(decide({ ...harbor, providerId: 'gone' }, 3_000n)).toEqual(
      review('PROVIDER_NOT_REACHABLE')
    )
    expect(decide({ ...harbor, providerId: null }, 2_999n)).toEqual(holdOnly)
  })

  it('asks for control of an own wallet exactly from the threshold on', () => {
    expect(decide(own, 999n, { controlShown: false })).toEqual(holdOnly)
    expect(decide(own, 1_000n)).toEqual({
      outcome: 'satisfied',
      method: 'control_shown',
    })
    expect(decide(own, 1_000n, { controlShown: false })).toEqual(
      review('CONTROL_NOT_SHOWN')
    )
  })

  it("asks a person about another person's wallet, whatever the vendor says of control", () => {
    const other: TravelRuleFacts = { ...own, recipient: 'other' }
    expect(decide(other, 999n)).toEqual(holdOnly)
    expect(decide(other, 1_000n)).toEqual(review('THIRD_PERSON_WALLET'))
  })
})

describe('exchangeCheckDelaySeconds', () => {
  it('is quick at first, then grows, and never passes a quarter of an hour', () => {
    expect([0, 5, 6, 7].map(exchangeCheckDelaySeconds)).toEqual([5, 5, 10, 20])
    expect(exchangeCheckDelaySeconds(1_000)).toBe(900)
  })
})
