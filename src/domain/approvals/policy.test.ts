import { describe, expect, it } from 'vitest'

import { LIMIT_LEVELS } from '../limits/levels'
import { inDollars } from '../money/dollars'
import { approvalCopy } from './copy'
import {
  addedUpMessage,
  amountNeedsSecondPerson,
  CARRY_ON_DECIDES,
  exitDecides,
  grantNeedsSecondPerson,
  levelNeedsSecondPerson,
  SECOND_APPROVAL_FROM_PATTERN,
} from './policy'

describe('amountNeedsSecondPerson', () => {
  it('needs a second person from the amount, and not one cent below', () => {
    const usd = (amount: bigint) =>
      amountNeedsSecondPerson('100.00', { asset: 'USD', amount })
    expect(usd(99_99n)).toBe(false)
    expect(usd(100_00n)).toBe(true)
    expect(usd(100_01n)).toBe(true)
  })

  it('compares ACUSD at its own scale', () => {
    const acusd = (amount: bigint) =>
      amountNeedsSecondPerson('100', { asset: 'ACUSD', amount })
    expect(acusd(99_999999n)).toBe(false)
    expect(acusd(100_000000n)).toBe(true)
    // As dollars this would be far over the line
    expect(acusd(100_00n)).toBe(false)
  })

  it('is off when unset, and on for every amount at zero', () => {
    const money = { asset: 'USD', amount: 1n }
    expect(amountNeedsSecondPerson(null, money)).toBe(false)
    expect(amountNeedsSecondPerson('0', money)).toBe(true)
  })

  it('always asks for an asset it cannot compare with dollars', () => {
    for (const asset of ['ACME', 'EUR']) {
      expect(amountNeedsSecondPerson('100', { asset, amount: 1n })).toBe(true)
    }
  })
})

describe('a payment that is let through in parts', () => {
  const usd = (amount: bigint) => ({ asset: 'USD', amount })
  const alone = inDollars('USD', 60_00n) + inDollars('ACUSD', 15_000000n)

  it('needs a second person for the part that reaches the amount', () => {
    expect(amountNeedsSecondPerson('100', usd(24_99n), alone)).toBe(false)
    expect(amountNeedsSecondPerson('100', usd(25_00n), alone)).toBe(true)
    const acusd = (amount: bigint) =>
      amountNeedsSecondPerson('100', { asset: 'ACUSD', amount }, alone)
    expect(acusd(24_999999n)).toBe(false)
    expect(acusd(25_000000n)).toBe(true)
    expect(amountNeedsSecondPerson(null, usd(25_00n), alone)).toBe(false)
  })

  it('says so, and only when the amount alone would take one person', () => {
    expect(addedUpMessage('100', usd(25_00n), alone)).toBe(
      'You released or resolved $75.00 for this customer in the last 24 hours. With this it is $100.00, and from $100.00 on it takes two people.'
    )
    expect(addedUpMessage('100', usd(24_99n), alone)).toBeNull()
    expect(addedUpMessage('100', usd(100_00n), alone)).toBeNull()
    expect(addedUpMessage('0', usd(1n), alone)).toBeNull()
    expect(addedUpMessage(null, usd(25_00n), alone)).toBeNull()
  })

  it('tells the second person what the first had let through', () => {
    const { because } = approvalCopy({
      action: 'hold.release',
      payload: { direction: 'out', alone: '75.00' },
    })
    expect(because).toBe(
      'On its own this takes one person. Whoever asked had released or resolved $75.00 for this customer in the 24 hours before.'
    )
  })
})

describe('exitDecides', () => {
  const parked = (
    parkedFrom: 'settled' | 'submitting',
    failureReason: string | null
  ) => ({
    kind: 'withdrawal' as const,
    parkedFrom,
    failureReason,
    frozenSince: false,
  })

  it('is so for carrying on only where that decides about money', () => {
    const decides = Object.keys(CARRY_ON_DECIDES).filter((reason) =>
      exitDecides(parked('submitting', reason), 'submitting')
    )
    expect(decides).toEqual(['LATE_RETURN_UNCOVERED', 'CUSTOMER_NOT_PAYABLE'])
    // A reason nobody has thought about yet
    for (const unknown of ['SOMETHING_NEW', null]) {
      expect(exitDecides(parked('submitting', unknown), 'submitting')).toBe(
        true
      )
    }
  })

  it('is so for carrying on with a payout of before a freeze, whatever it was parked for', () => {
    const harmless = Object.entries(CARRY_ON_DECIDES)
      .filter(([, decides]) => !decides)
      .map(([failureReason]) => failureReason)
    for (const failureReason of harmless) {
      const payout = { kind: 'withdrawal', failureReason } as const
      const exits = (frozenSince: boolean) =>
        (['created', 'submitting', 'submitted'] as const).map((state) =>
          exitDecides({ ...payout, parkedFrom: state, frozenSince }, state)
        )
      expect(exits(false), failureReason).toEqual([false, false, false])
      // One the provider has only waits for the answer
      expect(exits(true), failureReason).toEqual([true, true, false])
      // The bank may have a deposit that was tried, so it goes on
      expect(
        exitDecides(
          {
            kind: 'deposit',
            failureReason,
            parkedFrom: 'created',
            frozenSince: true,
          },
          'created'
        ),
        failureReason
      ).toBe(false)
    }
  })

  it('is so for every end', () => {
    const late = parked('settled', 'LATE_RETURN_UNCOVERED')
    const stuck = parked('submitting', 'PROVIDER_RETRIES_EXHAUSTED')
    expect(exitDecides(stuck, 'failed')).toBe(true)
    expect(exitDecides(stuck, 'settled')).toBe(true)
    expect(exitDecides(late, 'returned')).toBe(true)
  })
})

describe('levelNeedsSecondPerson', () => {
  it('asks for a raise alone, whatever the amount of the setting', () => {
    for (const from of ['0', '1000000']) {
      expect(
        LIMIT_LEVELS.filter((to) => levelNeedsSecondPerson(from, to))
      ).toEqual(['raised'])
    }
    expect(levelNeedsSecondPerson(null, 'raised')).toBe(false)
  })
})

describe('grantNeedsSecondPerson', () => {
  it('always asks for a staff role that can act', () => {
    for (const from of ['0', '1000000']) {
      expect(grantNeedsSecondPerson(from, ['ops_reviewer'])).toBe(true)
      expect(grantNeedsSecondPerson(from, ['customer', 'ops_admin'])).toBe(true)
    }
    expect(grantNeedsSecondPerson(null, ['ops_admin'])).toBe(false)
  })

  it('does not ask for a role that changes nothing, or for none', () => {
    expect(grantNeedsSecondPerson('0', ['auditor', 'customer'])).toBe(false)
    expect(grantNeedsSecondPerson('0', [])).toBe(false)
  })
})

describe('the setting', () => {
  it('takes dollars with cents at most', () => {
    for (const good of ['0', '1000', '250.50', '0.01', '99.9']) {
      expect(SECOND_APPROVAL_FROM_PATTERN.test(good), good).toBe(true)
    }
    for (const bad of ['', '-1', '1e3', '1,000', '0.001', '01', 'off', '5\n']) {
      expect(SECOND_APPROVAL_FROM_PATTERN.test(bad), bad).toBe(false)
    }
  })
})
