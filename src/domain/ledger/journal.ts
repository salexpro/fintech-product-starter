import { isAssetCode, type AssetCode } from '../money/assets'
import { MAX_DIGITS } from '../money/decimal'
import { sha256Hex } from '../shared/sha256'
import { isAccountCode, type Direction } from './accounts'
import { isBucket, type Bucket } from './buckets'

/** One line of a journal: an amount on one side of one account bucket. */
export interface Entry {
  /** Account code, such as cust:<id> or plat:bank. */
  readonly account: string
  readonly asset: AssetCode
  readonly bucket: Bucket
  readonly direction: Direction
  /** Minor units of the asset. Always more than zero. */
  readonly amount: bigint
}

export interface JournalDraft {
  /** What happened, as dotted lowercase words: deposit.settled. */
  kind: string
  /** The business object it happened to: a transfer id, a fill id. */
  reference: string
  entries: readonly Entry[]
  /** A note for people. Not part of the hash. */
  memo?: string
  /** The uniqHash of the journal this one undoes. */
  reverses?: string
}

/** A validated journal. Make one with buildJournal, never by hand. */
export interface Journal {
  readonly kind: string
  readonly reference: string
  /** In canonical order: by account, then asset, then bucket. */
  readonly entries: readonly Entry[]
  readonly memo?: string
  readonly reverses?: string
  /**
   * Fingerprint of kind, reference and entries. The database keeps it
   * unique, so posting the same journal twice changes nothing.
   */
  readonly uniqHash: string
}

export type LedgerErrorCode =
  | 'INVALID_KIND'
  | 'INVALID_REFERENCE'
  | 'TOO_FEW_ENTRIES'
  | 'INVALID_ACCOUNT'
  | 'INVALID_ASSET'
  | 'INVALID_BUCKET'
  | 'INVALID_DIRECTION'
  | 'INVALID_AMOUNT'
  | 'DUPLICATE_ENTRY'
  | 'UNBALANCED'
  | 'INVALID_REVERSES'
  | 'INSUFFICIENT_BALANCE'

export class LedgerError extends Error {
  override name = 'LedgerError'

  constructor(
    readonly code: LedgerErrorCode,
    message: string
  ) {
    super(message)
  }
}

const KIND_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/
const HASH_PATTERN = /^[0-9a-f]{64}$/
const MAX_AMOUNT = 10n ** BigInt(MAX_DIGITS) - 1n

export const debit = (
  account: string,
  asset: AssetCode,
  bucket: Bucket,
  amount: bigint
): Entry => ({ account, asset, bucket, direction: 'debit', amount })

export const credit = (
  account: string,
  asset: AssetCode,
  bucket: Bucket,
  amount: bigint
): Entry => ({ account, asset, bucket, direction: 'credit', amount })

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function compareEntries(a: Entry, b: Entry) {
  return (
    compareText(a.account, b.account) ||
    compareText(a.asset, b.asset) ||
    compareText(a.bucket, b.bucket)
  )
}

/** Debits minus credits for each asset. All zero in a balanced journal. */
export function netByAsset(entries: readonly Entry[]): Map<AssetCode, bigint> {
  const net = new Map<AssetCode, bigint>()
  for (const entry of entries) {
    const signed = entry.direction === 'debit' ? entry.amount : -entry.amount
    net.set(entry.asset, (net.get(entry.asset) ?? 0n) + signed)
  }
  return net
}

/**
 * The fingerprint of a journal: SHA-256 over kind, reference and the
 * entries in canonical order. The order the caller listed the entries
 * in does not change it, and neither does the memo.
 */
export function uniqHash(
  kind: string,
  reference: string,
  entries: readonly Entry[]
): string {
  const lines = [...entries]
    .sort(compareEntries)
    .map((entry) => [
      entry.account,
      entry.asset,
      entry.bucket,
      entry.direction,
      entry.amount.toString(),
    ])
  return sha256Hex(JSON.stringify(['journal.v1', kind, reference, lines]))
}

function assertEntry(entry: Entry) {
  if (typeof entry.account !== 'string' || !isAccountCode(entry.account)) {
    throw new LedgerError('INVALID_ACCOUNT', 'Not an account code')
  }
  if (typeof entry.asset !== 'string' || !isAssetCode(entry.asset)) {
    throw new LedgerError('INVALID_ASSET', `Unknown asset: ${entry.asset}`)
  }
  if (typeof entry.bucket !== 'string' || !isBucket(entry.bucket)) {
    throw new LedgerError('INVALID_BUCKET', `Unknown bucket: ${entry.bucket}`)
  }
  if (entry.direction !== 'debit' && entry.direction !== 'credit') {
    throw new LedgerError('INVALID_DIRECTION', 'Expected debit or credit')
  }
  if (
    typeof entry.amount !== 'bigint' ||
    entry.amount <= 0n ||
    entry.amount > MAX_AMOUNT
  ) {
    throw new LedgerError(
      'INVALID_AMOUNT',
      'An entry amount must be a bigint above zero'
    )
  }
}

/**
 * Checks a draft and returns the journal to post. It refuses:
 *
 * - fewer than two entries
 * - an amount that is zero, negative or not a bigint
 * - an unknown account code, asset or bucket
 * - the same account bucket twice
 * - debits that do not equal credits for every asset
 */
export function buildJournal(draft: JournalDraft): Journal {
  if (
    typeof draft.kind !== 'string' ||
    draft.kind.length > 64 ||
    !KIND_PATTERN.test(draft.kind)
  ) {
    throw new LedgerError(
      'INVALID_KIND',
      'A journal kind is dotted lowercase words, such as deposit.settled'
    )
  }
  if (
    typeof draft.reference !== 'string' ||
    draft.reference.length === 0 ||
    draft.reference.length > 128 ||
    draft.reference !== draft.reference.trim()
  ) {
    throw new LedgerError(
      'INVALID_REFERENCE',
      'A journal needs a reference of 1 to 128 characters'
    )
  }
  if (draft.reverses !== undefined && !HASH_PATTERN.test(draft.reverses)) {
    throw new LedgerError('INVALID_REVERSES', 'Not a journal hash')
  }
  if (!Array.isArray(draft.entries) || draft.entries.length < 2) {
    throw new LedgerError(
      'TOO_FEW_ENTRIES',
      'A journal needs at least two entries'
    )
  }

  const seen = new Set<string>()
  for (const entry of draft.entries) {
    assertEntry(entry)
    const key = `${entry.account}|${entry.asset}|${entry.bucket}`
    if (seen.has(key)) {
      throw new LedgerError(
        'DUPLICATE_ENTRY',
        `${entry.account} ${entry.asset} ${entry.bucket} appears twice`
      )
    }
    seen.add(key)
  }

  for (const [asset, net] of netByAsset(draft.entries)) {
    if (net !== 0n) {
      throw new LedgerError(
        'UNBALANCED',
        `Debits and credits differ for ${asset}`
      )
    }
  }

  const entries = Object.freeze(
    [...draft.entries].sort(compareEntries).map((entry) =>
      Object.freeze({
        account: entry.account,
        asset: entry.asset,
        bucket: entry.bucket,
        direction: entry.direction,
        amount: entry.amount,
      })
    )
  )

  return Object.freeze({
    kind: draft.kind,
    reference: draft.reference,
    entries,
    ...(draft.memo === undefined ? {} : { memo: draft.memo }),
    ...(draft.reverses === undefined ? {} : { reverses: draft.reverses }),
    uniqHash: uniqHash(draft.kind, draft.reference, entries),
  })
}

/**
 * The journal that undoes another: the same entries with debit and
 * credit swapped, linked to the original by its hash. Posting both
 * leaves every balance where it started.
 */
export function reverseJournal(
  journal: Journal,
  options: { kind?: string; memo?: string } = {}
): Journal {
  return buildJournal({
    kind: options.kind ?? `${journal.kind}.reverted`,
    reference: journal.reference,
    entries: journal.entries.map((entry) => ({
      ...entry,
      direction: entry.direction === 'debit' ? 'credit' : 'debit',
    })),
    memo: options.memo,
    reverses: journal.uniqHash,
  })
}
