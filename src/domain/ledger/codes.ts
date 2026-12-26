import type { AssetCode } from '../money/assets'
import type { Bucket } from './buckets'
import { LedgerError } from './journal'

/**
 * The numbers a store made of integers keeps in place of names, such as
 * TigerBeetle (docs/ledger-tigerbeetle.md).
 *
 * They are written into a ledger nobody can edit. So a number is never
 * changed and never given to another name, and a name that goes out of
 * use keeps its row. None of them is zero, which TigerBeetle refuses.
 */

/** The ledger of each asset. Only accounts of one ledger trade directly. */
export const ASSET_LEDGERS = {
  USD: 1,
  ACUSD: 2,
  ACME: 3,
  NOVA: 4,
  ORBT: 5,
} as const satisfies Record<AssetCode, number>

/** The code of an account that holds each bucket. */
export const BUCKET_CODES = {
  available: 1,
  locked: 2,
  reserved: 3,
  due: 4,
  pending: 5,
  circulation: 6,
} as const satisfies Record<Bucket, number>

/** The code of each kind of journal. All are below REVERTED. */
export const JOURNAL_CODES: Readonly<Record<string, number>> = {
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
}

/**
 * The ledger and the code of what is no money: the turns of a record in
 * TigerBeetle (src/server/ledger/tigerbeetle/turns.ts). Both are far above
 * what an asset, a bucket or a journal is ever given.
 */
export const TURN_LEDGER = 1_000_000
export const TURN_CODE = 10_000
/** Of a turn that decided nothing: all it was asked for was there. */
export const TURN_AGAIN_CODE = 10_001

/** Added to the code of a kind for the journal that undoes it. */
export const REVERTED = 1000
const REVERTED_SUFFIX = '.reverted'

/** The code of a journal's kind. A kind with none cannot be posted. */
export function journalCode(kind: string): number {
  const reverted = kind.endsWith(REVERTED_SUFFIX)
  const base = reverted ? kind.slice(0, -REVERTED_SUFFIX.length) : kind
  if (!Object.hasOwn(JOURNAL_CODES, base)) {
    throw new LedgerError(
      'INVALID_KIND',
      `No code for journals of kind ${kind}`
    )
  }
  return JOURNAL_CODES[base] + (reverted ? REVERTED : 0)
}

/** The kind a code was given to: journalCode() the other way round. */
export function journalKind(code: number): string {
  const reverted = code > REVERTED
  const base = reverted ? code - REVERTED : code
  const kind = Object.keys(JOURNAL_CODES).find(
    (candidate) => JOURNAL_CODES[candidate] === base
  )
  // Left out, it would be money nobody is shown
  if (!kind) {
    throw new LedgerError('INVALID_KIND', `No kind of journal for code ${code}`)
  }
  return reverted ? `${kind}${REVERTED_SUFFIX}` : kind
}
