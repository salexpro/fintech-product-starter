import { describe, expect, it } from 'vitest'

import {
  checkStatement,
  cleanDescription,
  graceEndsAt,
  importProblem,
  statementHash,
  STATEMENT_REFUSALS,
  STATEMENT_REFUSAL_MESSAGES,
  type BankStatement,
  type LastStatement,
} from './statement'

const day = (date: number, hour = 0) => new Date(Date.UTC(2026, 2, date, hour))

const statement = (over: Partial<BankStatement> = {}): BankStatement => ({
  id: 'st_8',
  sequence: 8,
  asset: 'USD',
  periodStart: day(8),
  periodEnd: day(9),
  opening: 500_00n,
  closing: 480_00n,
  lines: [
    {
      id: 'a',
      direction: 'in',
      amount: 30_00n,
      kind: 'deposit',
      bookedAt: day(8, 3),
      valueDate: '2026-03-08',
      providerReference: 'ref_a',
      ourReference: null,
      description: null,
    },
    {
      id: 'b',
      direction: 'out',
      amount: 50_00n,
      kind: 'payout',
      bookedAt: day(8, 4),
      valueDate: null,
      providerReference: 'ref_b',
      ourReference: null,
      description: null,
    },
  ],
  ...over,
})
const last: LastStatement = {
  sequence: 7,
  periodEnd: day(8),
  closing: 500_00n,
}
const [first, second] = statement().lines

describe('the checks of a statement', () => {
  it('lets a good one through, as the first of all and as the next', () => {
    expect(checkStatement(statement(), null)).toBeNull()
    expect(checkStatement(statement(), last)).toBeNull()
  })

  it.each<[string, Partial<BankStatement>, string]>([
    ['another asset', { asset: 'EUR' as 'USD' }, 'STATEMENT_WRONG_ASSET'],
    ['an empty period', { periodEnd: day(8) }, 'STATEMENT_PERIOD_INVALID'],
    ['an overlap', { periodStart: day(7) }, 'STATEMENT_PERIOD_INVALID'],
    ['a gap', { sequence: 9 }, 'STATEMENT_SEQUENCE_GAP'],
    [
      'another opening',
      { opening: 501_00n, closing: 481_00n },
      'STATEMENT_OPENING_MISMATCH',
    ],
    [
      'a line at the end of the period',
      { lines: [first, { ...second, bookedAt: day(9) }] },
      'STATEMENT_LINES_INVALID',
    ],
    [
      'the same line twice',
      { lines: [first, first] },
      'STATEMENT_LINES_INVALID',
    ],
    [
      'a line of nothing',
      { lines: [{ ...first, amount: 0n }] },
      'STATEMENT_LINES_INVALID',
    ],
    ['a wrong sum', { closing: 480_01n }, 'STATEMENT_LINES_DO_NOT_ADD_UP'],
  ])('refuses %s', (_, over, refusal) => {
    expect(checkStatement(statement(over), last)).toBe(refusal)
  })

  it('has a sentence for every refusal', () => {
    expect(Object.keys(STATEMENT_REFUSAL_MESSAGES)).toEqual([
      ...STATEMENT_REFUSALS,
    ])
  })
})

describe('the fingerprint of a statement', () => {
  it('ignores the order of the lines and sees every other change', () => {
    const hash = statementHash(statement())
    expect(statementHash(statement({ lines: [second, first] }))).toBe(hash)
    expect(
      statementHash(
        statement({ lines: [first, { ...second, description: 'x' }] })
      )
    ).not.toBe(hash)
  })
})

describe('the words of the bank', () => {
  it('are kept short, on one line and without account numbers', () => {
    expect(cleanDescription(null)).toBeNull()
    expect(cleanDescription('  \n ')).toBeNull()
    expect(cleanDescription('Payout\n to  customer')).toBe('Payout to customer')
    expect(cleanDescription('To DE89 3704 0044 0532 0130 00 rent')).toBe(
      'To **** rent'
    )
    expect(cleanDescription('Acct 1234-5678 90')).toBe('Acct ****')
    expect(cleanDescription('a'.repeat(300))).toHaveLength(80)
  })
})

describe('waiting', () => {
  it('ends after three whole days, so a Friday waits over the weekend', () => {
    // Friday 6 March: Saturday, Sunday and Monday pass
    expect(graceEndsAt(day(6, 0))).toEqual(day(10))
    expect(graceEndsAt(day(6, 23))).toEqual(day(10))
  })

  it('says when the import needs a person', () => {
    const fine = { lastError: null, coveredTo: day(8) }
    expect(importProblem(fine, day(9, 12))).toBeNull()
    expect(importProblem(fine, day(9, 13))).toBe('no_statement')
    // The bank is down: tried again, and nobody is called yet
    expect(
      importProblem({ ...fine, lastError: 'PROVIDER_UNAVAILABLE' }, day(9))
    ).toBeNull()
    expect(
      importProblem({ ...fine, lastError: 'STATEMENT_SEQUENCE_GAP' }, day(8, 1))
    ).toBe('refused')
  })
})
