import 'server-only'

import { eq, inArray } from 'drizzle-orm'

import { journalKind } from '~domain/ledger/codes'
import type { LedgerDifference } from '~domain/ledger/stores'
import type { AssetCode } from '~domain/money/assets'
import type { Tx } from '~server/db/client'
import {
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
} from '~server/db/schema'

import { tigerBeetle } from './client'
import { accountIdOf, intToUuid, namespaceTag, uuidToInt } from './ids'
import { findAll } from './records'
import { lockedFor } from './release'
import { lastDecision, legsBehind, nextTurn } from './turns'

/** A journal by its name, which is the same on both sides. */
export interface JournalName {
  kind: string
  reference: string
}

export interface Found extends JournalName {
  type: LedgerDifference
}

interface Side extends JournalName {
  /** What it moves each account in TigerBeetle by. Debits count as positive. */
  moves: Map<bigint, bigint>
}

const keyOf = ({ kind, reference }: JournalName) => `${kind} ${reference}`

const add = ({ moves }: Side, account: bigint, amount: bigint) =>
  moves.set(account, (moves.get(account) ?? 0n) + amount)

const isSame = (a: Side, b: Side) =>
  a.moves.size === b.moves.size &&
  [...a.moves].every(([account, amount]) => b.moves.get(account) === amount)

/** The journals of the register under these references, by name. */
async function inRegister(
  tx: Tx,
  namespace: string,
  references: readonly string[]
) {
  const rows = await tx
    .select({
      kind: ledgerJournals.kind,
      reference: ledgerJournals.reference,
      id: ledgerEntries.accountId,
      asset: ledgerEntries.asset,
      bucket: ledgerEntries.bucket,
      direction: ledgerEntries.direction,
      amount: ledgerEntries.amount,
    })
    .from(ledgerJournals)
    .innerJoin(ledgerEntries, eq(ledgerEntries.journalId, ledgerJournals.id))
    .where(inArray(ledgerJournals.reference, [...references]))
  const journals = new Map<string, Side>()
  for (const { kind, reference, direction, amount, ...place } of rows) {
    const key = keyOf({ kind, reference })
    const journal = journals.get(key) ?? { kind, reference, moves: new Map() }
    journals.set(key, journal)
    add(
      journal,
      // The register takes only the codes of assets that there are
      accountIdOf(namespace, { ...place, asset: place.asset as AssetCode }),
      direction === 'debit' ? amount : -amount
    )
  }
  return journals
}

/** The journals TigerBeetle holds under these references, by name. */
async function inTigerBeetle(namespace: string, references: readonly string[]) {
  const legs = await Promise.all(
    references.map((reference) =>
      findAll(tigerBeetle.queryTransfers, {
        user_data_128: uuidToInt(reference),
        user_data_64: namespaceTag(namespace),
      })
    )
  )
  const journals = new Map<string, Side & { writtenAt: bigint }>()
  for (const leg of legs.flat()) {
    const kind = journalKind(leg.code)
    const reference = intToUuid(leg.user_data_128)
    const key = keyOf({ kind, reference })
    const journal = journals.get(key) ?? {
      kind,
      reference,
      writtenAt: leg.timestamp,
      moves: new Map(),
    }
    journals.set(key, journal)
    add(journal, leg.debit_account_id, leg.amount)
    add(journal, leg.credit_account_id, -leg.amount)
  }
  return journals
}

/**
 * Whether a journal that Postgres does not know is the lock of a request that
 * was lost, which can be given back: it is a lock, alone in its chain, with
 * nothing decided about the record since.
 *
 * Postgres has to know whose it is. If it does not, it is older than the
 * customer, and no request to it can have been the one that was lost.
 */
async function isOrphanedLock(
  tx: Tx,
  namespace: string,
  { kind, reference, writtenAt, moves }: Side & { writtenAt: bigint }
): Promise<boolean> {
  const about = lockedFor(kind, reference)
  if (!about) return false
  const last = await lastDecision(namespace, about, await nextTurn(tx, about))
  if (last?.guard.user_data_32 !== 1) return false
  const [leg] = await legsBehind(last.guard)
  if (leg?.timestamp !== writtenAt) return false

  const records = await tigerBeetle.lookupAccounts([...moves.keys()])
  const owners = new Set(
    records.map((record) => intToUuid(record.user_data_128))
  )
  const known = await tx
    .select({ id: ledgerAccounts.id })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.id, [...owners]))
  return known.length === owners.size
}

/**
 * What the two sides do not agree on, among all the journals under these
 * references.
 *
 * The register is read first. What it has was in TigerBeetle before it
 * committed, so what is missing there afterwards is lost, and never only
 * late. The other way round a journal can be late: its transaction may still
 * be open. One that was written after `youngerThan` is not looked at yet.
 */
export async function compare(
  tx: Tx,
  namespace: string,
  references: readonly string[],
  youngerThan: bigint
): Promise<Found[]> {
  const registered = await inRegister(tx, namespace, references)
  const held = await inTigerBeetle(namespace, references)
  const found: Found[] = []

  for (const [key, { kind, reference }] of registered) {
    if (!held.has(key)) {
      found.push({ type: 'only_in_postgres', kind, reference })
    }
  }
  for (const [key, journal] of held) {
    const { kind, reference, writtenAt } = journal
    const other = registered.get(key)
    if (other) {
      if (!isSame(journal, other)) {
        found.push({ type: 'different_entries', kind, reference })
      }
    } else if (writtenAt <= youngerThan) {
      const isOrphaned = await isOrphanedLock(tx, namespace, journal)
      const type = isOrphaned ? 'orphaned_lock' : 'only_in_tigerbeetle'
      found.push({ type, kind, reference })
    }
  }
  return found
}
