import { describe, expect, it } from 'vitest'

import { CUSTOMER_STATUSES, type CustomerFacts } from '../customers/customer'
import {
  ACTIONS,
  capabilitiesFor,
  capabilityFor,
  INELIGIBLE_REASON_COPY,
  INELIGIBLE_REASONS,
  isAction,
  isIneligibleReason,
  type Action,
  type Capability,
  type EligibilityFacts,
  type IneligibleReason,
} from './capabilities'

const verifiedAt = new Date('2026-03-01T10:00:00.000Z')

const allowed: Capability = { allowed: true }
const refused = (reason: IneligibleReason): Capability => ({
  allowed: false,
  reason,
})

/** Every customer the rules can meet: none, and each status with and without verification. */
const customerCases: [string, CustomerFacts | null][] = [
  ['no customer record', null],
  ...CUSTOMER_STATUSES.flatMap((status): [string, CustomerFacts][] => [
    [`${status}, verified`, { status, verifiedAt }],
    [`${status}, not verified`, { status, verifiedAt: null }],
  ]),
]

/**
 * The matrix, written out by hand as the rules read, and not worked
 * out from the code under test.
 */
function expected(action: Action, facts: EligibilityFacts): Capability {
  if (facts.customer === null) return refused('CUSTOMER_REQUIRED')
  switch (facts.customer.status) {
    case 'closed':
      return refused('ACCOUNT_CLOSED')
    case 'restricted':
      return refused('ACCOUNT_RESTRICTED')
    case 'active':
      if (facts.customer.verifiedAt === null) {
        return refused('IDENTITY_NOT_VERIFIED')
      }
      return action === 'withdraw' && !facts.secondFactor
        ? refused('SECOND_FACTOR_REQUIRED')
        : allowed
  }
}

describe('the lists', () => {
  it('name the four actions', () => {
    expect(ACTIONS).toEqual(['deposit', 'withdraw', 'trade', 'convert'])
  })

  it('name the six reasons, as stable codes', () => {
    expect(INELIGIBLE_REASONS).toEqual([
      'CUSTOMER_REQUIRED',
      'ACCOUNT_CLOSED',
      'ACCOUNT_RESTRICTED',
      'IDENTITY_NOT_VERIFIED',
      'IDENTITY_DECLINED',
      'SECOND_FACTOR_REQUIRED',
    ])
    for (const reason of INELIGIBLE_REASONS) {
      expect(reason).toMatch(/^[A-Z][A-Z_]+$/)
    }
  })

  it('tell an action and a reason from any other value', () => {
    expect(isAction('withdraw')).toBe(true)
    expect(isIneligibleReason('ACCOUNT_CLOSED')).toBe(true)
    for (const value of ['Withdraw', 'transfer', '', null, undefined, 1]) {
      expect(isAction(value)).toBe(false)
      expect(isIneligibleReason(value)).toBe(false)
    }
  })
})

describe('capabilityFor: the whole matrix', () => {
  const rows = customerCases.flatMap(([name, customer]) =>
    [true, false].flatMap((secondFactor) =>
      ACTIONS.map(
        (action) =>
          [
            action,
            name,
            secondFactor ? 'with' : 'without',
            { customer, secondFactor },
          ] as const
      )
    )
  )

  it('has a row for every action, customer and second factor', () => {
    // 4 actions, 7 customers (none, and 3 statuses twice), 2 factors
    expect(rows).toHaveLength(4 * 7 * 2)
  })

  it.each(rows)('%s for %s, %s a second factor', (action, _name, _f, facts) => {
    expect(capabilityFor(action, facts)).toEqual(expected(action, facts))
  })
})

describe('the rules, one by one', () => {
  const ready: EligibilityFacts = {
    customer: { status: 'active', verifiedAt },
    secondFactor: true,
  }

  it('opens everything to an active, verified customer with a second factor', () => {
    expect(capabilitiesFor(ready)).toEqual({
      deposit: allowed,
      withdraw: allowed,
      trade: allowed,
      convert: allowed,
    })
  })

  it('asks for a second factor to withdraw, and for nothing else', () => {
    expect(capabilitiesFor({ ...ready, secondFactor: false })).toEqual({
      deposit: allowed,
      withdraw: refused('SECOND_FACTOR_REQUIRED'),
      trade: allowed,
      convert: allowed,
    })
  })

  it('refuses everything to a user without a customer record', () => {
    for (const secondFactor of [true, false]) {
      const all = capabilitiesFor({ customer: null, secondFactor })
      for (const action of ACTIONS) {
        expect(all[action]).toEqual(refused('CUSTOMER_REQUIRED'))
      }
    }
  })

  it('refuses everything until identity is verified', () => {
    const all = capabilitiesFor({
      customer: { status: 'active', verifiedAt: null },
      secondFactor: true,
    })
    for (const action of ACTIONS) {
      expect(all[action]).toEqual(refused('IDENTITY_NOT_VERIFIED'))
    }
  })

  it('tells a customer declined for good so, and points to support', () => {
    const all = capabilitiesFor({
      customer: { status: 'active', verifiedAt: null },
      secondFactor: true,
      identityDeclined: true,
    })
    for (const action of ACTIONS) {
      expect(all[action]).toEqual(refused('IDENTITY_DECLINED'))
    }
    expect(INELIGIBLE_REASON_COPY.IDENTITY_DECLINED).toMatch(
      /cannot take a new application\. Contact support/
    )
    // A closed or restricted account is still told first
    expect(
      capabilityFor('deposit', {
        customer: { status: 'restricted', verifiedAt: null },
        secondFactor: true,
        identityDeclined: true,
      })
    ).toEqual(refused('ACCOUNT_RESTRICTED'))
  })

  it('refuses everything on a restricted or closed account, verified or not', () => {
    for (const verified of [verifiedAt, null]) {
      for (const [status, reason] of [
        ['restricted', 'ACCOUNT_RESTRICTED'],
        ['closed', 'ACCOUNT_CLOSED'],
      ] as const) {
        const all = capabilitiesFor({
          customer: { status, verifiedAt: verified },
          secondFactor: true,
        })
        for (const action of ACTIONS) {
          expect(all[action]).toEqual(refused(reason))
        }
      }
    }
  })

  it('names the reason that is hardest to fix when several apply', () => {
    // Closed, not verified and no second factor: closed is what matters
    expect(
      capabilityFor('withdraw', {
        customer: { status: 'closed', verifiedAt: null },
        secondFactor: false,
      })
    ).toEqual(refused('ACCOUNT_CLOSED'))
    // Not verified and no second factor: verify first
    expect(
      capabilityFor('withdraw', {
        customer: { status: 'active', verifiedAt: null },
        secondFactor: false,
      })
    ).toEqual(refused('IDENTITY_NOT_VERIFIED'))
  })

  it('gives every action an answer', () => {
    expect(Object.keys(capabilitiesFor(ready))).toEqual([...ACTIONS])
  })
})

describe('the copy', () => {
  it('has one short, plain sentence for every reason', () => {
    expect(Object.keys(INELIGIBLE_REASON_COPY).sort()).toEqual(
      [...INELIGIBLE_REASONS].sort()
    )
    for (const sentence of Object.values(INELIGIBLE_REASON_COPY)) {
      expect(sentence).toMatch(/^[A-Z].*\.$/)
      expect(sentence.length).toBeLessThanOrEqual(90)
      // Words for a person, not codes
      expect(sentence).not.toMatch(/[A-Z]{2,}_|[\u2013\u2014]/)
    }
  })
})
