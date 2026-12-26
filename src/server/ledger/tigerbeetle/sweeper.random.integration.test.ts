import { eq } from 'drizzle-orm'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Transfer as Leg } from 'tigerbeetle-node'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { customerAccountCode } from '~domain/ledger/accounts'
import { requestConversion } from '~server/conversions/create'
import { withTx, type Tx } from '~server/db/client'
import { conversions, orders, transfers } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { placeOrder } from '~server/orders/place'
import { createWithdrawal } from '~server/transfers/create'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { ledgerActions } from '~test/setup/test-ledger'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'

import { JournalNotNewError, LedgerOutcomeUnknownError } from '../errors'
import { health } from '../health'
import { closeLedger, tigerBeetle } from './client'
import { giveBackLocks, orphanedLocks, sweep } from './sweeper'

// Requests that lock money, sent once or again, and the sweeper at the same
// time, with everything lost that can be: commits, chains, and answers. Which
// of them, a seed says. What is left at the end has to be what the records in
// Postgres say, and not one lock more

setTigerBeetleStore()

const SEEDS = [1, 2, 3]
const STEPS = 160
const WORKERS = 4
const MINUTE = 60_000

/**
 * What happens to a run at one of its chains: it is sent and answered, it is
 * never sent, it arrives when the run is long over, or its answer is lost.
 */
const FATES = ['ok', 'ok', 'ok', 'cut', 'late', 'landed'] as const
class Lost extends Error {}

/** Numbers from 0 to 1, the same ones for the same seed. */
const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296
}

let t: TestDb
const { snapshot } = ledgerActions(() => t)

describe.skipIf(!tigerBeetleInfo)('requests and the sweeper, at random', () => {
  beforeEach(async () => {
    t = await createTigerBeetleDb({ poolMax: 30 })
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => now })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    setRouteRuntime(undefined)
    await t.close()
  })
  afterAll(() => closeLedger())

  const now = new Date('2026-05-04T09:00:00.000Z')

  it.each(SEEDS)(
    'leaves no lock behind and gives none back twice: seed %i',
    async (seed) => {
      const random = randomFrom(seed)
      const pick = <T>(all: readonly T[]) =>
        all[Math.floor(random() * all.length)]

      const run = new AsyncLocalStorage<{ fate: (typeof FATES)[number] }>()
      const late: Leg[][] = []
      const send = tigerBeetle.createTransfers
      vi.spyOn(tigerBeetle, 'createTransfers').mockImplementation(
        async (batch) => {
          const fate = random() < 0.7 ? run.getStore()?.fate : 'ok'
          if (fate === 'late') late.push(batch)
          if (fate === 'landed') await send(batch)
          if (fate && fate !== 'ok') throw new LedgerOutcomeUnknownError()
          return send(batch)
        }
      )

      const people = await Promise.all(
        [1, 2].map(async () => {
          const { id } = await createTestCustomer(t)
          await fundTestCustomer(t, id, 100_000_00n)
          return id
        })
      )
      const newRequest = () => {
        const base = {
          customerId: pick(people),
          idempotencyKey: crypto.randomUUID(),
          actor: { type: 'system' },
          trigger: 'manual',
          now,
        } as const
        const cents = BigInt(100 + Math.floor(random() * 900))
        return pick([
          (tx: Tx) =>
            createWithdrawal(tx, {
              ...base,
              amount: cents * 10n,
              fundingSourceId: 'fs_demo_savings',
            }),
          (tx: Tx) =>
            requestConversion(tx, {
              ...base,
              direction: 'mint',
              usdAmount: cents,
            }),
          // Another price, and so another amount, whenever it is sent
          (tx: Tx) =>
            placeOrder(tx, {
              ...base,
              now: new Date(now.getTime() + Math.floor(random() * 60) * MINUTE),
              symbol: 'NOVA',
              side: 'buy',
              type: 'market',
              quantity: 1_000_000n,
              limitPrice: null,
            }),
        ])
      }

      const seen = { made: 0, lost: 0, swept: 0 }
      /** Requests with no answer yet. Some are sent again, and some never. */
      const unanswered: ReturnType<typeof newRequest>[] = []
      const ask = async (request: ReturnType<typeof newRequest>) => {
        try {
          await run.run({ fate: pick(FATES) }, () =>
            withTx(t.db, async (tx) => {
              await request(tx)
              if (random() < 0.3) throw new Lost()
            })
          )
          seen.made += 1
        } catch (error) {
          // Its lock was given back, or has another amount: a new key it is
          if (error instanceof JournalNotNewError) return
          if (
            !(error instanceof Lost) &&
            !(error instanceof LedgerOutcomeUnknownError)
          ) {
            throw error
          }
          seen.lost += 1
          unanswered.push(request)
        }
      }
      const later = () => new Date(Date.now() + 2 * MINUTE)
      const work = async () => {
        for (let step = 0; step < STEPS / WORKERS; step += 1) {
          const dice = random()
          if (dice < 0.35) await ask(newRequest())
          else if (dice < 0.6 && unanswered.length > 0) {
            const at = Math.floor(random() * unanswered.length)
            await ask(unanswered.splice(at, 1)[0])
          } else if (dice < 0.7 && late.length > 0) await send(late.shift()!)
          else {
            await run.run({ fate: pick(FATES) }, async () => {
              const { handled } = await sweep(t.db, {
                now: later(),
                budgetMs: 10_000,
              })
              seen.swept += handled
            })
          }
        }
      }
      await Promise.all(Array.from({ length: WORKERS }, work))

      // Everything has arrived, and the sweeper has its way
      for (const batch of late) await send(batch)
      await sweep(t.db, { now: later(), budgetMs: 60_000 })
      await giveBackLocks(t.db, later(), undefined, 1_000)
      expect(await sweep(t.db, { now: later(), budgetMs: 60_000 })).toEqual({
        handled: 0,
        stuck: 0,
      })
      expect(await orphanedLocks(t.db, 1)).toEqual([])
      expect(await health(t.db)).toMatchObject({ ok: true })
      for (const id of people) {
        const locks = [
          ...(await t.db
            .select({ amount: transfers.amount })
            .from(transfers)
            .where(eq(transfers.customerId, id))),
          ...(await t.db
            .select({ amount: orders.lockedAmount })
            .from(orders)
            .where(eq(orders.customerId, id))),
          ...(await t.db
            .select({ amount: conversions.usdAmount })
            .from(conversions)
            .where(eq(conversions.customerId, id))),
        ]
        const locked = locks.reduce((sum, { amount }) => sum + amount, 0n)
        expect(await snapshot(customerAccountCode(id))).toEqual({
          'USD|available': 100_000_00n - locked,
          'USD|locked': locked,
        })
      }
      // It was no easy run
      expect(Math.min(...Object.values(seen))).toBeGreaterThan(10)
    },
    120_000
  )
})
