import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { TRANSFER_LIMITS } from '../transfers/limits'
import { MAX_ORDER_QUANTITY } from '../orders/limits'
import { MAX_CONVERSION_CENTS } from '../conversions/conversion'
import { checkPersonName } from '../travel-rule/names'
import { checkLabel } from '../transfers/destinations'
import {
  checkDemoConversion,
  checkDemoDeposit,
  checkDemoDestination,
  checkDemoDestinationLabel,
  checkDemoOrder,
  checkDemoWithdrawal,
  DEMO_BUDGET_COPY,
  DEMO_DESTINATION_LABELS,
  DEMO_LIMIT_CODES,
  DEMO_MAX_CONVERSION,
  DEMO_MAX_DEPOSIT,
  DEMO_MAX_ORDER_QUANTITY,
  DEMO_MAX_WITHDRAWAL,
  DEMO_DAILY_WRITE_BUDGET,
  DEMO_WRITE_BUDGET,
  DEMO_CONVERSION_HINT,
  DEMO_ORDER_HINT,
  DEMO_RECIPIENT_NAMES,
  demoCapped,
  demoTransferHint,
} from './limits'

describe('the demo caps', () => {
  it('are below the product limits, so they are the ones a visitor meets', () => {
    expect(DEMO_MAX_DEPOSIT).toBeLessThan(TRANSFER_LIMITS.deposit.USD.max)
    expect(DEMO_MAX_WITHDRAWAL.USD).toBeLessThan(
      TRANSFER_LIMITS.withdrawal.USD.max
    )
    expect(DEMO_MAX_WITHDRAWAL.ACUSD).toBeLessThan(
      TRANSFER_LIMITS.withdrawal.ACUSD.max
    )
    expect(DEMO_MAX_ORDER_QUANTITY).toBeLessThan(MAX_ORDER_QUANTITY)
    expect(DEMO_MAX_CONVERSION).toBeLessThan(MAX_CONVERSION_CENTS)
  })

  it('leave room for the tour and what comes after it: a deposit, a buy, a conversion and a withdrawal of a few hundred dollars', () => {
    expect(checkDemoDeposit(500_00n).ok).toBe(true)
    expect(checkDemoOrder(1_000000n).ok).toBe(true)
    expect(checkDemoConversion(250_00n).ok).toBe(true)
    expect(checkDemoWithdrawal('USD', 250_00n).ok).toBe(true)
    expect(checkDemoWithdrawal('ACUSD', 25_660000n).ok).toBe(true)
  })

  it('take a deposit at the cap and refuse one cent more', () => {
    expect(checkDemoDeposit(5_000_00n)).toEqual({ ok: true })
    expect(checkDemoDeposit(5_000_01n)).toEqual({
      ok: false,
      code: 'DEMO_DEPOSIT_TOO_LARGE',
      field: 'amount',
      message: 'In the demo, a deposit is at most $5,000.00.',
    })
  })

  it('take a withdrawal at the cap and refuse the smallest unit more, in each asset', () => {
    expect(checkDemoWithdrawal('USD', 2_000_00n)).toEqual({ ok: true })
    expect(checkDemoWithdrawal('USD', 2_000_01n)).toEqual({
      ok: false,
      code: 'DEMO_WITHDRAWAL_TOO_LARGE',
      field: 'amount',
      message: 'In the demo, a withdrawal is at most $2,000.00.',
    })
    expect(checkDemoWithdrawal('ACUSD', 2_000_000000n)).toEqual({ ok: true })
    expect(checkDemoWithdrawal('ACUSD', 2_000_000001n)).toMatchObject({
      ok: false,
      code: 'DEMO_WITHDRAWAL_TOO_LARGE',
      message: 'In the demo, a withdrawal is at most 2,000.00 ACUSD.',
    })
  })

  it('take an order at the cap and refuse the smallest lot more', () => {
    expect(checkDemoOrder(25_000000n)).toEqual({ ok: true })
    expect(checkDemoOrder(25_000001n)).toEqual({
      ok: false,
      code: 'DEMO_ORDER_TOO_LARGE',
      field: 'quantity',
      message: 'In the demo, an order is at most 25 shares.',
    })
  })

  it('take a conversion at the cap and refuse one cent more', () => {
    expect(checkDemoConversion(2_000_00n)).toEqual({ ok: true })
    expect(checkDemoConversion(2_000_01n)).toEqual({
      ok: false,
      code: 'DEMO_CONVERSION_TOO_LARGE',
      field: 'amount',
      message: 'In the demo, a conversion is at most $2,000.00.',
    })
  })
})

describe('the button of a money form in the demo', () => {
  const sizeStates = ['above_maximum', 'insufficient_funds', 'ready'] as const
  const view = (state: string, reason: string | null = null) => ({
    state,
    label: 'Convert to ACUSD',
    disabled: state !== 'ready',
    reason,
  })
  const past = checkDemoConversion(DEMO_MAX_CONVERSION + 1n)
  const within = checkDemoConversion(DEMO_MAX_CONVERSION)

  it('is left as it is while the amount is within the cap', () => {
    expect(demoCapped(view('ready'), within, sizeStates)).toEqual(view('ready'))
  })

  it.each(sizeStates)(
    'is off with the cap as its reason when the amount is past it, from %s',
    (state) => {
      expect(
        demoCapped(
          view(state, 'The largest conversion is $100,000.00.'),
          past,
          sizeStates
        )
      ).toEqual({
        state,
        label: 'Convert to ACUSD',
        disabled: true,
        reason: 'In the demo, a conversion is at most $2,000.00.',
      })
    }
  )

  it.each(['loading', 'not_eligible', 'submitting'])(
    'keeps the words of %s, which comes before the amount is read',
    (state) => {
      const before = view(state, 'Loading your balance.')
      expect(demoCapped(before, past, sizeStates)).toEqual(before)
    }
  )
})

describe('the hints of the forms in the demo', () => {
  it('name the demo cap as the largest amount, and the product smallest', () => {
    expect(demoTransferHint('deposit', 'USD')).toBe(
      'From $1.00 to $5,000.00 per deposit in the demo.'
    )
    expect(demoTransferHint('withdrawal', 'USD')).toBe(
      'From $1.00 to $2,000.00 per withdrawal in the demo.'
    )
    expect(demoTransferHint('withdrawal', 'ACUSD')).toBe(
      'From 1.00 ACUSD to 2,000.00 ACUSD per withdrawal in the demo.'
    )
    expect(DEMO_ORDER_HINT).toBe('At most 25 shares per order in the demo.')
    expect(DEMO_CONVERSION_HINT).toBe(
      'From $1.00 to $2,000.00 per conversion in the demo.'
    )
  })

  it('agree with what the caps let through and refuse', () => {
    expect(checkDemoDeposit(DEMO_MAX_DEPOSIT).ok).toBe(true)
    expect(checkDemoDeposit(DEMO_MAX_DEPOSIT + 1n).ok).toBe(false)
    expect(checkDemoOrder(DEMO_MAX_ORDER_QUANTITY).ok).toBe(true)
    expect(checkDemoConversion(DEMO_MAX_CONVERSION + 1n).ok).toBe(false)
  })

  it('say nothing for a pair that is not offered', () => {
    expect(demoTransferHint('deposit', 'ACUSD')).toBeNull()
  })
})

describe('the names of a withdrawal address in the demo', () => {
  it('are a short list, each a name the product itself accepts', () => {
    expect(DEMO_DESTINATION_LABELS.length).toBeGreaterThanOrEqual(3)
    for (const label of DEMO_DESTINATION_LABELS) {
      expect(checkLabel(label)).toEqual({ ok: true, label })
      expect(checkDemoDestinationLabel(label)).toEqual({ ok: true })
    }
  })

  it('refuse anything else, and say what to choose', () => {
    for (const typed of ['my wallet', 'Something I typed', '', 'My wallet!']) {
      expect(checkDemoDestinationLabel(typed)).toEqual({
        ok: false,
        code: 'DEMO_LABEL_NOT_OFFERED',
        field: 'label',
        message:
          'In the demo, choose a name from the list: My wallet, Savings wallet, Exchange account, Hardware wallet, A friend.',
      })
    }
  })

  it('offer the people who can receive too, each a name the form takes', () => {
    for (const recipientName of DEMO_RECIPIENT_NAMES) {
      expect(checkPersonName(recipientName).ok).toBe(true)
      expect(
        checkDemoDestination({ label: 'A friend', recipientName })
      ).toEqual({ ok: true })
    }
    expect(
      checkDemoDestination({ label: 'A friend', recipientName: null })
    ).toEqual({ ok: true })
    expect(
      checkDemoDestination({ label: 'A friend', recipientName: 'Ann Typed' })
    ).toMatchObject({
      ok: false,
      code: 'DEMO_LABEL_NOT_OFFERED',
      field: 'details.recipientName',
    })
  })
})

describe('the write budget', () => {
  it('is short, and far larger for a demo person than for one visitor', () => {
    for (const budget of Object.values(DEMO_WRITE_BUDGET)) {
      expect(budget.windowSeconds).toBeLessThanOrEqual(15 * 60)
      expect(budget.limit).toBeGreaterThanOrEqual(12)
    }
    // A backstop, not a limit a visitor meets
    expect(DEMO_WRITE_BUDGET.perPerson.limit).toBeGreaterThanOrEqual(
      DEMO_WRITE_BUDGET.perSession.limit * 10
    )
    expect(DEMO_WRITE_BUDGET.perAddress.limit).toBeGreaterThanOrEqual(
      DEMO_WRITE_BUDGET.perSession.limit
    )
  })

  it('is the table in docs/demo.md', () => {
    const doc = readFileSync(
      new URL('../../../docs/demo.md', import.meta.url),
      'utf8'
    )
    const section = doc.split('### Write budget')[1]?.split('\n### ')[0] ?? ''
    const written = [
      ...section.matchAll(/^\| (\w.*?) *\| ([\d,]+) .*`(\w+)`/gm),
    ].map(([, per, writes, code]) => `${per}: ${writes}, ${code}`)
    const writes = ({ limit }: { limit: number }) =>
      limit.toLocaleString('en-US')
    expect(written).toEqual([
      `Address: ${writes(DEMO_WRITE_BUDGET.perAddress)}, ${DEMO_LIMIT_CODES.address_rate_limited}`,
      `Address, in a day: ${writes(DEMO_DAILY_WRITE_BUDGET.perAddress)}, ${DEMO_LIMIT_CODES.address_daily_limited}`,
      `Session (a visitor): ${writes(DEMO_WRITE_BUDGET.perSession)}, ${DEMO_LIMIT_CODES.session_rate_limited}`,
      `Person, every visit: ${writes(DEMO_WRITE_BUDGET.perPerson)}, ${DEMO_LIMIT_CODES.user_rate_limited}`,
    ])
  })

  it('says what happened in plain words', () => {
    for (const copy of Object.values(DEMO_BUDGET_COPY)) {
      expect(copy).toMatch(/^This .*\.$/)
      expect(copy).not.toMatch(/[–—]/)
    }
  })
})

describe('the codes', () => {
  it('are unique and all start with DEMO_', () => {
    const codes = Object.values(DEMO_LIMIT_CODES)
    expect(new Set(codes).size).toBe(codes.length)
    for (const code of codes) expect(code).toMatch(/^DEMO_[A-Z_]+$/)
  })
})
