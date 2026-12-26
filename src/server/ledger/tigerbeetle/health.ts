import 'server-only'

import { sql } from 'drizzle-orm'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Bucket } from '~domain/ledger/buckets'
import type { AssetCode } from '~domain/money/assets'
import type { Executor } from '~server/db/client'

import type { LedgerAccount } from '../accounts'
import { tigerBeetleNamespace } from '../choice'
import type { LedgerPort } from '../port'
import { healthOf, registerHealth } from '../register'
import { tigerBeetle } from './client'
import { accountIdOf, namespaceTag, uuidToInt } from './ids'
import { findAll, placeOf } from './records'

/** The most accounts one query answers with. */
const PAGE = 8_189
/** Balances that disagree which the check names, as the Postgres one does. */
const LISTED = 100

/** How often it waits for the register to catch up, and for how long. */
const LOOKS = 4
const PAUSE_MS = 500

/** Everything that ever went in or out. It only grows, on both sides. */
interface Totals {
  debits: bigint
  credits: bigint
}
const NOTHING: Totals = { debits: 0n, credits: 0n }

const isAhead = (a: Totals, b: Totals = NOTHING) =>
  a.debits > b.debits || a.credits > b.credits

/**
 * Compares the balances in TigerBeetle with the entries in the register.
 *
 * Posts go on meanwhile, so the two are never read at one moment. But a
 * journal is in TigerBeetle before it is in the register, and there as soon
 * as its transaction commits. So TigerBeetle may never be behind what the
 * register said before it, and the register has to catch up with it soon.
 * On an account that is busy all the time, later posts can hide what is
 * missing. The other accounts of the journal show it, if they are not.
 *
 * A lock that a lost request left is a difference until it is given back.
 *
 * It lists an account whose totals differ also when the balances agree: the
 * journals that are missing on one side then moved the same amount there and
 * back.
 */
export const health: LedgerPort['health'] = async (db) => {
  const namespace = await tigerBeetleNamespace(db)
  const before = await registerTotals(db, namespace)
  const accounts = await findAll(
    tigerBeetle.queryAccounts,
    { user_data_64: namespaceTag(namespace) },
    PAGE
  )
  const records = new Map(
    accounts.map((account) => [
      account.id,
      {
        owner: account.user_data_128,
        ...placeOf(account),
        debits: account.debits_posted,
        credits: account.credits_posted,
      },
    ])
  )

  const behind = [...before.totals.keys()].filter((id) =>
    isAhead(before.totals.get(id)!, records.get(id))
  )
  let register = before
  let ahead = [...records.keys()]
  for (let look = 0; ; look++) {
    ahead = ahead.filter((id) =>
      isAhead(records.get(id)!, register.totals.get(id))
    )
    if (ahead.length === 0 || look === LOOKS) break
    await sleep(PAUSE_MS)
    register = await registerTotals(db, namespace)
  }

  const balanceMismatches = [...new Set([...behind, ...ahead])]
    .map((id) => {
      const entries = register.totals.get(id)
      const { owner, asset, bucket } = records.get(id) ?? entries!
      const { code, normalSide } = register.accounts.get(owner) ?? {
        // Postgres may be older than TigerBeetle, and not know the account
        code: `unknown:${owner.toString(16)}`,
        normalSide: 'credit' as const,
      }
      const net = ({ debits, credits }: Totals = NOTHING) =>
        normalSide === 'credit' ? credits - debits : debits - credits
      return {
        account: code,
        asset,
        bucket,
        balance: net(records.get(id)),
        entries: net(entries),
      }
    })
    .sort((a, b) =>
      `${a.account} ${a.asset} ${a.bucket}`.localeCompare(
        `${b.account} ${b.asset} ${b.bucket}`
      )
    )
    .slice(0, LISTED)
  return healthOf({ ...(await registerHealth(db)), balanceMismatches })
}

/** What the entries of the register add up to, by the id in TigerBeetle. */
async function registerTotals(db: Executor, namespace: string) {
  const { rows } = await db.execute<{
    id: string
    code: string
    normalSide: LedgerAccount['normalSide']
    // Null for an account with no entry
    asset: AssetCode | null
    bucket: Bucket
    debits: string
    credits: string
  }>(sql`
    SELECT a.id, a.code, a.normal_side AS "normalSide", e.asset, e.bucket,
           coalesce(sum(e.amount) FILTER (WHERE e.direction = 'debit'), 0)::text
             AS debits,
           coalesce(sum(e.amount) FILTER (WHERE e.direction = 'credit'), 0)::text
             AS credits
      FROM ledger_accounts a
      LEFT JOIN ledger_entries e ON e.account_id = a.id
     GROUP BY a.id, e.asset, e.bucket
  `)
  const accounts = new Map(rows.map((row) => [uuidToInt(row.id), row]))
  const totals = new Map(
    rows.flatMap(({ id, asset, bucket, debits, credits }) =>
      asset === null
        ? []
        : [
            [
              accountIdOf(namespace, { id, asset, bucket }),
              {
                owner: uuidToInt(id),
                asset,
                bucket,
                debits: BigInt(debits),
                credits: BigInt(credits),
              },
            ] as const,
          ]
    )
  )
  return { accounts, totals }
}
