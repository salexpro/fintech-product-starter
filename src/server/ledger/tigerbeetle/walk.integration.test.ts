import { CreateTransferStatus } from 'tigerbeetle-node/dist/bindings.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { JOURNAL_CODES } from '~domain/ledger/codes'
import { ledgerJournals } from '~server/db/schema'
import type { TestDb } from '~test/setup/test-db'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'
import { createWorld, moneyFlows, type World } from '~test/support/money-flows'

import { health } from '../health'
import { closeLedger, tigerBeetle } from './client'

// Every flow once for each chain TigerBeetle takes on the way (lostIn). Right
// after that chain, Postgres ends the session of the transaction it belongs
// to, as when the server dies between the two writes. Then the outbox tries
// again, or the person asks again, and it has to end as it does when nothing
// goes wrong.
//
// The chains are counted in a run without a fault, so a step that is added to
// a flow is one more place to fail, with nothing to write here.

setTigerBeetleStore()

let t: TestDb
let world: World
/** Chains TigerBeetle took, and the one after which the session ends. */
const chains = { taken: 0, loseAfter: 0 }

/** What each call of endSession() ended. */
let ended: unknown[] = []

/**
 * Ends the session of the transaction that waits for TigerBeetle. What it
 * ended is looked at after the flow: whatever is thrown in here is taken for
 * the fault itself, and tried again.
 */
async function endSession() {
  const { rows } = await t.pool.query(
    `SELECT pg_terminate_backend(pid, 5000) AS ended
       FROM pg_stat_activity
      WHERE datname = current_database()
        AND state LIKE 'idle in transaction%'`
  )
  ended.push(rows)
}

async function runFlow(name: string, loseAfter: number) {
  ended = []
  const end = await world.run(moneyFlows[name], () =>
    Object.assign(chains, { taken: 0, loseAfter })
  )
  // One transaction, or it ended something else as well
  expect(ended).toEqual(loseAfter > 0 ? [[{ ended: true }]] : [])
  return end
}

/**
 * The chains of a flow after which a commit is lost, one in each run. A
 * provider that stays down is asked some thirty times, and each time takes a
 * chain like the one before. So of a long flow only the first four count, and
 * the last four. No other flow has more than eight.
 */
const lostIn = (taken: number) =>
  Array.from({ length: taken }, (_, index) => index + 1).filter(
    (chain) => chain <= 4 || chain > taken - 4
  )

describe.skipIf(!tigerBeetleInfo)('a commit that is lost', () => {
  beforeAll(async () => {
    t = await createTigerBeetleDb()
    world = await createWorld(t)
    const send = tigerBeetle.createTransfers
    vi.spyOn(tigerBeetle, 'createTransfers').mockImplementation(
      async (batch) => {
        const answers = await send(batch)
        const isTaken = answers.every(
          ({ status }) => status === CreateTransferStatus.created
        )
        if (isTaken && ++chains.taken === chains.loseAfter) await endSession()
        return answers
      }
    )
    // Every fault is logged, as it should be
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    world?.close()
    closeLedger()
    await t?.close()
  })

  it.each(Object.keys(moneyFlows))(
    'at any chain changes nothing about the end: %s',
    async (name) => {
      const undisturbed = await runFlow(name, 0)
      const { taken } = chains
      expect(taken).toBeGreaterThan(0)
      for (const lost of lostIn(taken)) {
        const end = await runFlow(name, lost)
        expect(end, `lost after chain ${lost} of ${taken}`).toEqual(undisturbed)
        expect(chains.taken).toBeGreaterThanOrEqual(lost)
        expect(await health(t.db)).toMatchObject({ ok: true })
      }
    },
    240_000
  )

  // A new template with no flow above would never lose a commit
  it('was tried with every kind of journal there is', async () => {
    const rows = await t.db
      .selectDistinct({ kind: ledgerJournals.kind })
      .from(ledgerJournals)
    expect(rows.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(Object.keys(JOURNAL_CODES))
    )
  })
})
