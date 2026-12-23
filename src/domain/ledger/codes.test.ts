import { describe, expect, it } from 'vitest'

import { ASSET_CODES } from '../money/assets'
import { BUCKETS } from './buckets'
import {
  ASSET_LEDGERS,
  BUCKET_CODES,
  JOURNAL_CODES,
  journalCode,
  journalKind,
  REVERTED,
  TURN_AGAIN_CODE,
  TURN_CODE,
  TURN_LEDGER,
} from './codes'
import { LedgerError } from './journal'
import * as templates from './templates'

/** Every kind of journal there is a posting template for. */
const kinds = Object.values(templates).flatMap((value) =>
  typeof value === 'function' && 'kind' in value ? [value.kind] : []
)

describe('the codes of the ledger', () => {
  it('exist for every asset, every bucket and every template', () => {
    expect(Object.keys(ASSET_LEDGERS).toSorted()).toEqual(
      ASSET_CODES.toSorted()
    )
    expect(Object.keys(BUCKET_CODES).toSorted()).toEqual(BUCKETS.toSorted())
    expect(kinds).toHaveLength(19)
    for (const kind of kinds) {
      expect(journalCode(`${kind}.reverted`)).toBe(journalCode(kind) + REVERTED)
      for (const each of [kind, `${kind}.reverted`]) {
        expect(journalKind(journalCode(each))).toBe(each)
      }
    }
  })

  it('lead back to the kind, and to nothing for a code that was given to none', () => {
    for (const kind of kinds) {
      for (const name of [kind, `${kind}.reverted`]) {
        expect(journalKind(journalCode(name))).toBe(name)
      }
    }
    for (const code of [0, 100, REVERTED, 1999, TURN_CODE]) {
      expect(() => journalKind(code)).toThrow(LedgerError)
    }
  })

  it('are each given once, and fit the field that holds them', () => {
    for (const table of [ASSET_LEDGERS, BUCKET_CODES, JOURNAL_CODES]) {
      const codes = Object.values(table)
      expect(new Set(codes).size).toBe(codes.length)
      expect(Math.min(...codes)).toBeGreaterThan(0)
      // So that no code is also that of a revert
      expect(Math.max(...codes)).toBeLessThan(REVERTED)
    }
    expect(TURN_LEDGER).toBeGreaterThan(2 * REVERTED)
    expect(TURN_CODE).toBeGreaterThan(2 * REVERTED)
  })

  // A second copy on purpose. These numbers are in ledgers nobody can edit,
  // so a new name is added to both, and no line is changed or taken out
  it('never change and never go to another name', () => {
    expect(REVERTED).toBe(1000)
    expect(TURN_LEDGER).toBe(1_000_000)
    expect(TURN_CODE).toBe(10_000)
    expect(TURN_AGAIN_CODE).toBe(10_001)
    expect(ASSET_LEDGERS).toEqual({
      USD: 1,
      ACUSD: 2,
      ACME: 3,
      NOVA: 4,
      ORBT: 5,
    })
    expect(BUCKET_CODES).toEqual({
      available: 1,
      locked: 2,
      reserved: 3,
      due: 4,
      pending: 5,
      circulation: 6,
    })
    expect(JOURNAL_CODES).toEqual({
      'deposit.initiated': 101,
      'deposit.settled': 102,
      'withdrawal.locked': 201,
      'withdrawal.settled': 202,
      'conversion.mint.locked': 301,
      'conversion.mint.reserved': 302,
      'conversion.mint.submitted': 303,
      'conversion.mint.confirmed': 304,
      'conversion.burn.locked': 311,
      'conversion.burn.reserved': 312,
      'conversion.burn.submitted': 313,
      'conversion.burn.confirmed': 314,
      'trade.buy.locked': 401,
      'trade.buy.filled': 402,
      'trade.buy.released': 403,
      'trade.sell.locked': 411,
      'trade.sell.filled': 412,
      'trade.sell.released': 413,
      'trade.settled': 421,
    })
  })

  it('are refused for a kind that has none', () => {
    for (const kind of ['deposit.lost', 'toString', 'deposit', '.reverted']) {
      expect(() => journalCode(kind)).toThrow(LedgerError)
    }
    expect(() => journalKind(TURN_CODE)).toThrow(LedgerError)
  })
})
