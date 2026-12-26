// Compares TigerBeetle with the register in Postgres, as background work
// does, and lists what the two do not agree on. It gives nothing back.
//
//   pnpm ledger:compare
//
// Background work gives back a few locks of lost requests by itself. More of
// them at once are what a Postgres that went back to a backup looks like, and
// then the money may have left already. A person who knows that it is not so
// gives them back here, with the number they looked at:
//
//   pnpm ledger:compare --give-back 8
//
// It gives back none at all once Postgres was restored or a standby took
// over, until a person has been here. With nothing to give back, that is:
//
//   pnpm ledger:compare --give-back 0
//
// When to do that is in docs/runbooks/tigerbeetle.md.
import '../load-env'

import { asc, isNull } from 'drizzle-orm'

import { EnvError } from '~lib/env'
import { closeDb, getDb } from '~server/db/client'
import { ledgerDifferences } from '~server/db/schema'
import { isInTigerBeetle } from '~server/ledger/choice'
import { hasGoneBack, RELEASE_LIMIT } from '~server/ledger/differences'
import { closeLedger } from '~server/ledger/tigerbeetle/client'
import {
  compareAll,
  giveBackLocks,
  orphanedLocks,
  trustPostgres,
} from '~server/ledger/tigerbeetle/sweeper'

const USAGE = 'Usage: pnpm ledger:compare [--give-back <number of locks>]'

async function main() {
  const [option, number, ...rest] = process.argv.slice(2)
  // Digits and nothing else: an empty text would be read as zero
  const isNumber = option === '--give-back' && /^\d+$/.test(number ?? '')
  if (rest.length > 0 || (option !== undefined && !isNumber)) {
    throw new EnvError(USAGE)
  }
  const giveBack = isNumber ? Number(number) : null
  if (!isInTigerBeetle()) {
    throw new EnvError(
      'The ledger is in Postgres, so there is nothing to compare.'
    )
  }

  try {
    const db = getDb()
    // Also what is a second old: after a failover that is what is missing
    const { done } = await compareAll(db, new Date(), undefined, {
      youngToo: true,
    })
    if (!done) {
      throw new EnvError('Background work is comparing them now. Try again.')
    }
    const open = await db
      .select()
      .from(ledgerDifferences)
      .where(isNull(ledgerDifferences.endedAt))
      .orderBy(asc(ledgerDifferences.type), asc(ledgerDifferences.foundAt))
    for (const { type, kind, reference, foundAt, claimedAt } of open) {
      const state = claimedAt ? '  being given back' : ''
      console.log(
        `${foundAt.toISOString()}  ${type}  ${kind}  ${reference}${state}`
      )
    }
    const locks = await orphanedLocks(db, open.length + 1)
    console.log(
      `${open.length} in all, and ${locks.length} of them are locks of lost requests that nobody gives back yet.`
    )

    if (await hasGoneBack(db)) {
      console.log(
        'Postgres was restored from a backup, or a standby took over. Until this is run with --give-back, no lock is given back.'
      )
    }

    if (giveBack === null) return
    if (giveBack !== locks.length) {
      throw new EnvError(
        `Nothing was given back: there are ${locks.length} locks, not ${giveBack}. Look at them first.`
      )
    }
    // First, because no lock is claimed in a Postgres that went back
    await trustPostgres(db)
    const released = await giveBackLocks(db, new Date(), undefined, giveBack)
    const left = await orphanedLocks(db, giveBack + 1)
    console.log(
      `Gave back ${released}, and ${left.length} are left. ${
        left.length > RELEASE_LIMIT
          ? `That is more than ${RELEASE_LIMIT}, so background work gives none of them back. Run this again.`
          : 'Background work goes on with any that are left.'
      }`
    )
  } finally {
    // An open client would keep the script from ending
    closeLedger()
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error instanceof EnvError ? error.message : error)
  process.exitCode = 1
})
