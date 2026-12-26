import { eq, isNull, sql } from 'drizzle-orm'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Transfer as Leg } from 'tigerbeetle-node'
import { CreateTransferStatus } from 'tigerbeetle-node/dist/bindings.js'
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
import {
  buyFilled,
  buyLocked,
  withdrawalLocked,
} from '~domain/ledger/templates'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { requestConversion } from '~server/conversions/create'
import { createDb, createPool, withTx, type Tx } from '~server/db/client'
import { requestRecordId } from '~server/db/record-id'
import {
  auditLog,
  ledgerDifferences,
  ledgerJournals,
  ledgerSweep,
  orderFills,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { placeOrder } from '~server/orders/place'
import { applyBrokerOrder, submitOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import { opsOverview } from '~server/ops/overview'
import type { OutboxEvent } from '~server/outbox/handlers'
import { clearScreened } from '~server/transfers/clear'
import { createWithdrawal } from '~server/transfers/create'
import {
  failTransfer,
  lockTransfer,
  moveTransfer,
  settleTransfer,
  type Transfer,
} from '~server/transfers/moves'
import {
  createTestCustomer,
  fundTestAcusd,
  fundTestCustomer,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { ledgerActions, postJournals } from '~test/setup/test-ledger'
import { placeTestOrder } from '~test/setup/test-orders'
import {
  createTigerBeetleDb,
  onNextChain,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'

import { thisPostgres } from '../choice'
import { openDifferences } from '../differences'
import { JournalNotNewError } from '../errors'
import { health } from '../health'
import { ledgerHealthView } from '../ops-ledger'
import { post } from '../post'
import { accountsOf, insertEntries, insertJournal } from '../register'
import { closeLedger, tigerBeetle } from './client'
import { claim, NotOrphanedError } from './release'
import {
  compareAll,
  giveBackLocks,
  orphanedLocks,
  sweep,
  trustPostgres,
} from './sweeper'

// The job that compares TigerBeetle with the register, on a real one of
// each. Every test has a database of its own, and so a ledger of its own

setTigerBeetleStore()

const MINUTE = 60_000
const SHARE = 1_000_000n
const system = { type: 'system' } as const
const now = new Date('2026-05-04T09:00:00.000Z')

let t: TestDb
const { snapshot, count } = ledgerActions(() => t)

type Step = (tx: Tx) => Promise<unknown>
const lost = new Error('the commit was lost')

/** Runs a step that lands in TigerBeetle, and whose commit is lost. */
const loseCommit = (step: Step) =>
  expect(
    withTx(t.db, async (tx) => {
      await step(tx)
      throw lost
    })
  ).rejects.toBe(lost)

/**
 * A run of the job, by default when all that was posted is old enough. The
 * age is measured against the clock of TigerBeetle, which is the real one.
 */
const run = (minutes = 2, budgetMs = 60_000) =>
  sweep(t.db, { now: new Date(Date.now() + minutes * MINUTE), budgetMs })

const differences = async () =>
  (
    await t.db
      .select()
      .from(ledgerDifferences)
      .where(isNull(ledgerDifferences.endedAt))
      .orderBy(ledgerDifferences.kind)
  ).map(({ type, kind, reference, claimedAt }) => ({
    ...{ type, kind, reference },
    claimed: claimedAt !== null,
  }))

/** A customer with 1,000 dollars. */
async function customer() {
  const { id } = await createTestCustomer(t)
  await fundTestCustomer(t, id, 1_000_00n)
  return { id, code: customerAccountCode(id) }
}

const withdraw =
  (customerId: string, amount: bigint, idempotencyKey = crypto.randomUUID()) =>
  async (tx: Tx) =>
    (
      await createWithdrawal(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_savings',
        actor: system,
        idempotencyKey,
        now,
      })
    ).transfer

const place =
  (
    side: 'buy' | 'sell',
    customerId: string,
    idempotencyKey = crypto.randomUUID(),
    at = now
  ) =>
  (tx: Tx) =>
    placeOrder(tx, {
      customerId,
      symbol: 'NOVA',
      side,
      type: 'market',
      quantity: SHARE,
      limitPrice: null,
      idempotencyKey,
      now: at,
      actor: system,
      trigger: 'manual',
    })

const convert =
  (direction: 'mint' | 'burn', customerId: string): Step =>
  (tx) =>
    requestConversion(tx, {
      customerId,
      direction,
      usdAmount: 100_00n,
      idempotencyKey: crypto.randomUUID(),
      now,
      actor: system,
      trigger: 'manual',
    })

/** Two shares, bought for 20 dollars. */
async function giveShares(customerId: string) {
  const id = crypto.randomUUID()
  const amount = 20_00n
  await withTx(t.db, (tx) =>
    postJournals(
      tx,
      buyLocked({ orderId: id, customerId, amount }),
      buyFilled({
        fillId: id,
        customerId,
        symbol: 'NOVA',
        quantity: 2n * SHARE,
        amount,
      })
    )
  )
}

const onTransfer =
  (id: string, decide: (tx: Tx, transfer: Transfer) => Promise<unknown>) =>
  async (tx: Tx) =>
    decide(tx, (await lockTransfer(tx, id))!)

const fail = (id: string) =>
  onTransfer(id, (tx, transfer) =>
    failTransfer(tx, transfer, {
      to: 'failed',
      reason: TRANSFER_REASONS.provider_failed,
      now,
    })
  )

const settle = (id: string) =>
  onTransfer(id, (tx, transfer) => settleTransfer(tx, transfer, now))

/** A withdrawal of 400 dollars that is with the bank. */
async function submitted(customerId: string): Promise<string> {
  const { id } = await withTx(t.db, withdraw(customerId, 400_00n))
  await withTx(
    t.db,
    onTransfer(id, (tx, transfer) => clearScreened(tx, transfer, {}))
  )
  await withTx(
    t.db,
    onTransfer(id, (tx, transfer) =>
      moveTransfer(tx, transfer, {
        to: 'submitted',
        changes: { providerReference: id },
      })
    )
  )
  return id
}

/** Locks 400 of the 1,000 dollars. */
const LOCKED = { 'USD|available': 600_00n, 'USD|locked': 400_00n }
const FREE = { 'USD|available': 1_000_00n }

/** A step whose transaction has done all but commit, which it does when told. */
async function holdOpen(step: Step): Promise<() => Promise<void>> {
  let commit = () => {}
  const told = new Promise<void>((resolve) => (commit = resolve))
  let transaction = Promise.resolve()
  await new Promise<void>((resolve, reject) => {
    transaction = withTx(t.db, async (tx) => {
      await step(tx)
      resolve()
      await told
    })
    transaction.catch(reject)
  })
  return async () => {
    commit()
    await transaction
  }
}

/** Until a transaction waits for a lock that another one has. */
const isWaiting = () =>
  vi.waitFor(async () => {
    const { rowCount } = await t.pool.query(
      `SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`
    )
    expect(rowCount).toBe(1)
  })

/** TigerBeetle says yes to the next chain, and has forgotten it. */
const forgetNextChain = (forgotten: Leg[][] = []) =>
  vi
    .spyOn(tigerBeetle, 'createTransfers')
    .mockImplementationOnce(async (batch) => {
      forgotten.push(batch)
      return batch.map(() => ({
        status: CreateTransferStatus.created,
        timestamp: 1n,
      }))
    })

const stateOf = async (id: string) =>
  (await t.db.select().from(transfers).where(eq(transfers.id, id)))[0]?.state

describe.skipIf(!tigerBeetleInfo)('the ledger sweeper', () => {
  beforeEach(async () => {
    t = await createTigerBeetleDb({ poolMax: 20 })
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => now })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    setRouteRuntime(undefined)
    await t.close()
  })
  afterAll(() => closeLedger())

  describe('the lock of a lost request', () => {
    it.each<[string, (customerId: string) => Step]>([
      ['a withdrawal', (id) => withdraw(id, 400_00n)],
      ['a buy', (id) => place('buy', id)],
      ['a sell', (id) => place('sell', id)],
      ['a conversion to ACUSD', (id) => convert('mint', id)],
      ['a conversion to dollars', (id) => convert('burn', id)],
    ])('is given back: %s', async (_, request) => {
      const { id, code } = await customer()
      await fundTestAcusd(t, id, 500_00n)
      await giveShares(id)
      const before = await snapshot(code)
      await loseCommit(request(id))
      expect(await snapshot(code)).not.toEqual(before)

      expect(await run()).toEqual({ handled: 2, stuck: 0 })
      expect(await snapshot(code)).toEqual(before)
      expect(await differences()).toEqual([])
      expect(await health(t.db)).toMatchObject({ ok: true })
      // Nothing is left to do
      expect(await run()).toEqual({ handled: 0, stuck: 0 })
      expect(await snapshot(code)).toEqual(before)
    })

    it('leaves its two journals and an audit row, that say why', async () => {
      const { id } = await customer()
      const known = (await t.db.select().from(ledgerJournals)).length
      await loseCommit(withdraw(id, 400_00n))
      await run()
      const [lock, back] = (await t.db.select().from(ledgerJournals))
        .toSorted((a, b) => a.postedAt.getTime() - b.postedAt.getTime())
        .slice(known)
      expect(lock).toMatchObject({
        kind: 'withdrawal.locked',
        memo: 'The request that locked this was lost',
      })
      expect(back).toMatchObject({
        kind: 'withdrawal.locked.reverted',
        reversesJournalId: lock.id,
        memo: 'Given back: the request that locked this was lost',
      })
      const entry = eq(auditLog.entityId, lock.id)
      expect(await t.db.select().from(auditLog).where(entry)).toMatchObject([
        { action: 'ledger.journal.reverted', actorType: 'system' },
      ])
    })

    it('spends the key of the request, and the customer goes on with a new one', async () => {
      const { id, code } = await customer()
      const key = crypto.randomUUID()
      await loseCommit(withdraw(id, 400_00n, key))
      await run()
      await expect(
        withTx(t.db, withdraw(id, 400_00n, key))
      ).rejects.toBeInstanceOf(JournalNotNewError)
      expect(await snapshot(code)).toEqual(FREE)
      await withTx(t.db, withdraw(id, 400_00n))
      expect(await snapshot(code)).toEqual(LOCKED)
      await run()
      expect(await snapshot(code)).toEqual(LOCKED)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('is left alone for a minute', async () => {
      const { id, code } = await customer()
      await loseCommit(withdraw(id, 400_00n))
      expect(await run(0)).toEqual({ handled: 0, stuck: 0 })
      expect(await differences()).toEqual([])
      expect(await snapshot(code)).toEqual(LOCKED)
      await run()
      expect(await snapshot(code)).toEqual(FREE)
    })

    it('stays with the request that was sent again', async () => {
      const { id, code } = await customer()
      const key = crypto.randomUUID()
      await loseCommit(withdraw(id, 400_00n, key))
      const transfer = await withTx(t.db, withdraw(id, 400_00n, key))
      expect(await run()).toEqual({ handled: 0, stuck: 0 })
      expect(await snapshot(code)).toEqual(LOCKED)
      expect(await stateOf(transfer.id)).toBe('created')
    })

    it('is given back when the request was sent again and lost again', async () => {
      const { id, code } = await customer()
      const request = withdraw(id, 400_00n)
      for (let times = 0; times < 3; times += 1) await loseCommit(request)
      await run()
      expect(await snapshot(code)).toEqual(FREE)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('is given back when a buy came again at another price, and was refused', async () => {
      const { id, code } = await customer()
      const key = crypto.randomUUID()
      const later = new Date(now.getTime() + 60 * MINUTE)
      const again = () => withTx(t.db, place('buy', id, key, later))
      await loseCommit(place('buy', id, key))
      const locked = (await snapshot(code))['USD|locked']

      await expect(again()).rejects.toBeInstanceOf(JournalNotNewError)
      expect((await snapshot(code))['USD|locked']).toBe(locked)
      await run()
      expect(await snapshot(code)).toEqual(FREE)
      await expect(again()).rejects.toBeInstanceOf(JournalNotNewError)
      const other = await withTx(t.db, place('buy', id, undefined, later))
      expect(other.lockedAmount).not.toBe(locked)
      expect((await snapshot(code))['USD|locked']).toBe(other.lockedAmount)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('is given back when the same key came for something else', async () => {
      const { id, code } = await customer()
      await giveShares(id)
      const before = await snapshot(code)
      const key = crypto.randomUUID()
      await loseCommit(place('buy', id, key))
      const sell = () => withTx(t.db, place('sell', id, key))
      await expect(sell()).rejects.toBeInstanceOf(JournalNotNewError)
      await run()
      expect(await snapshot(code)).toEqual(before)

      // The order of that key is a sell now. The buy never was one
      await sell()
      await run()
      expect(await snapshot(code)).toEqual({
        ...before,
        'NOVA|available': 1_000_000n,
        'NOVA|locked': 1_000_000n,
      })
      expect(await health(t.db)).toMatchObject({ ok: true })
    })
  })

  describe('one key for two orders, of which one was lost', () => {
    /** A customer with dollars and shares, who can place either side. */
    const trader = async () => {
      const { id, code } = await customer()
      const orderId = crypto.randomUUID()
      const bought = { customerId: id, amount: 20_00n }
      await withTx(t.db, (tx) =>
        postJournals(
          tx,
          buyLocked({ ...bought, orderId }),
          buyFilled({
            ...bought,
            fillId: orderId,
            symbol: 'NOVA',
            quantity: 2n * SHARE,
          })
        )
      )
      return { id, code, key: crypto.randomUUID(), all: await snapshot(code) }
    }

    it('gives back the second lock, after the first was given back and refused', async () => {
      const { id, code, key, all } = await trader()
      await loseCommit(place('sell', id, key))
      await run()
      await expect(withTx(t.db, place('sell', id, key))).rejects.toBeInstanceOf(
        JournalNotNewError
      )
      await loseCommit(place('buy', id, key))
      await run()
      expect(await snapshot(code)).toEqual(all)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('gives back both, when the sweeper died between them', async () => {
      const { id, code, key, all } = await trader()
      await loseCommit(place('sell', id, key))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(tigerBeetle, 'createTransfers').mockRejectedValueOnce(
        new Error('killed before the release')
      )
      await run()
      vi.restoreAllMocks()
      await loseCommit(place('buy', id, key))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      // The first release finds the second lock in its way, until it is claimed
      await run()
      await run(3)
      vi.restoreAllMocks()
      expect(await snapshot(code)).toEqual(all)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })
  })

  describe('a request and the sweeper on one lock', () => {
    it.each(['sent once', 'sent again after it was lost'])(
      'an open request is never robbed: %s',
      async (what) => {
        const { id, code } = await customer()
        const request = withdraw(id, 400_00n)
        if (what !== 'sent once') await loseCommit(request)
        const commit = await holdOpen(request)

        // Far older than any request, and still open
        await run(60)
        await run(60)
        expect(await snapshot(code)).toEqual(LOCKED)
        expect(await differences()).toMatchObject([
          { type: 'orphaned_lock', claimed: false },
        ])

        await commit()
        await run(60)
        expect(await snapshot(code)).toEqual(LOCKED)
        expect(await differences()).toEqual([])
        expect(await health(t.db)).toMatchObject({ ok: true })
      }
    )

    it('a request that comes during the claim waits, and is refused', async () => {
      const { id, code } = await customer()
      const request = withdraw(id, 400_00n)
      await loseCommit(request)

      let again: Promise<unknown> | undefined
      const look = tigerBeetle.lookupTransfers
      vi.spyOn(tigerBeetle, 'lookupTransfers')
        .mockImplementationOnce(look)
        .mockImplementationOnce(look)
        // The claim, which is in the register by now
        .mockImplementationOnce(async (ids) => {
          again = withTx(t.db, request).catch((error: unknown) => error)
          await isWaiting()
          return look(ids)
        })
      await run()
      expect(await again).toBeInstanceOf(JournalNotNewError)
      expect(await snapshot(code)).toEqual(FREE)
    })

    it('a request that comes once the release is on its way is refused', async () => {
      const { id, code } = await customer()
      const request = withdraw(id, 400_00n)
      await loseCommit(request)
      let again: Promise<unknown> | undefined
      onNextChain(async () => {
        again = withTx(t.db, request).catch((error: unknown) => error)
        await isWaiting()
      })
      await run()
      expect(await again).toBeInstanceOf(JournalNotNewError)
      expect(await snapshot(code)).toEqual(FREE)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('exactly one of the two wins, whoever comes first', async () => {
      const { id, code } = await customer()
      for (let round = 0; round < 60; round += 1) {
        const request = withdraw(id, 10_00n)
        await loseCommit(request)
        const ask = () => withTx(t.db, request).catch((error: unknown) => error)
        let answer: unknown
        // One comes once the other has its chain on the way, or both at once
        const first = (['request', 'sweeper', 'either'] as const)[round % 3]
        if (first === 'request') {
          let swept: Promise<unknown> | undefined
          onNextChain(() => void (swept = run()))
          answer = await ask()
          await swept
        } else if (first === 'sweeper') {
          let asked: Promise<unknown> | undefined
          onNextChain(() => void (asked = ask()))
          await run()
          answer = await asked
        } else {
          ;[answer] = await Promise.all([
            sleep(Math.random() * 40).then(ask),
            sleep(Math.random() * 20).then(() => run()),
          ])
        }
        await run()

        const isGivenBack = answer instanceof JournalNotNewError
        if (first !== 'either') expect(isGivenBack).toBe(first === 'sweeper')
        if (isGivenBack) {
          expect(await snapshot(code)).toEqual(FREE)
        } else {
          expect(answer).toMatchObject({ state: 'created' })
          expect((await snapshot(code))['USD|locked']).toBe(10_00n)
          await withTx(t.db, fail((answer as { id: string }).id))
        }
        expect(await differences()).toEqual([])
      }
      expect(await health(t.db)).toMatchObject({ ok: true })
    }, 120_000)
  })

  describe('a sweeper that is killed', () => {
    beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))

    it('before it commits its claim: nothing is claimed', async () => {
      const { id, code } = await customer()
      const request = withdraw(id, 400_00n)
      await loseCommit(request)
      const journals = await count(ledgerJournals)
      const look = tigerBeetle.lookupTransfers
      vi.spyOn(tigerBeetle, 'lookupTransfers')
        .mockImplementationOnce(look)
        // The claim, once it is all written
        .mockImplementationOnce(look)
        .mockRejectedValueOnce(new Error('killed'))
      await run()
      expect(await count(ledgerJournals)).toBe(journals)
      expect(await differences()).toMatchObject([{ claimed: false }])
      await withTx(t.db, request)
      await run()
      expect(await snapshot(code)).toEqual(LOCKED)
      expect(await differences()).toEqual([])
    })

    it.each([
      ['before the release is sent', 'cut'],
      ['with the release on its way', 'late'],
      ['once the release is in', 'landed'],
    ])('after its claim, %s: it is given back, once', async (_, what) => {
      const { id, code } = await customer()
      const request = withdraw(id, 400_00n)
      await loseCommit(request)
      let chain: Leg[] = []
      const send = tigerBeetle.createTransfers
      vi.spyOn(tigerBeetle, 'createTransfers').mockImplementationOnce(
        async (batch) => {
          chain = batch
          if (what === 'landed') await send(batch)
          throw new Error('killed')
        }
      )
      await run()
      expect(await snapshot(code)).toEqual(what === 'landed' ? FREE : LOCKED)
      expect(await differences()).toMatchObject([{ claimed: true }])
      // Nobody else can have it any more
      await expect(withTx(t.db, request)).rejects.toBeInstanceOf(
        JournalNotNewError
      )

      await run()
      expect(await snapshot(code)).toEqual(FREE)
      expect(await differences()).toEqual([])
      const [first] = await send(chain)
      expect(CreateTransferStatus[first.status]).toMatch(/^exists/)
      await run()
      expect(await snapshot(code)).toEqual(FREE)
      expect(await differences()).toEqual([])
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('between two pages: the next one goes on from there', async () => {
      const { id } = await customer()
      // One transfer alone, so that the page ends within a chain
      const about = { type: 'transfer', id: crypto.randomUUID() } as const
      await withTx(t.db, (tx) => post(tx, about))
      const requests = Array.from({ length: 220 }, () => withdraw(id, 1_00n))
      for (const request of requests) await loseCommit(request)

      const ask = tigerBeetle.queryTransfers
      let pages = 0
      vi.spyOn(tigerBeetle, 'queryTransfers').mockImplementation((filter) => {
        if (filter.limit === 200) pages += 1
        // Its journals are read by then, and nothing of it is written down
        if (pages === 2 && filter.limit === 32) throw new Error('killed')
        return ask(filter)
      })
      await expect(run()).rejects.toThrow('killed')
      vi.mocked(tigerBeetle.queryTransfers).mockRestore()
      const first = await differences()
      expect(first.length).toBeGreaterThan(90)
      expect(first.length).toBeLessThan(100)

      await run()
      const all = await differences()
      expect(new Set(all.map(({ reference }) => reference)).size).toBe(220)
      expect(all).toHaveLength(220)
    }, 60_000)
  })

  describe('more than five at once', () => {
    const orphan = async (many: number) => {
      const { id, code } = await customer()
      const requests = Array.from({ length: many }, () => withdraw(id, 10_00n))
      for (const request of requests) await loseCommit(request)
      return { code, requests }
    }

    it('are all given back when there are five', async () => {
      const { code } = await orphan(5)
      await run()
      expect(await snapshot(code)).toEqual(FREE)
    })

    it('six orphans release none, and wait for a person', async () => {
      const { code, requests } = await orphan(6)
      const locked = { 'USD|available': 940_00n, 'USD|locked': 60_00n }
      expect(await run()).toEqual({ handled: 6, stuck: 0 })
      expect(await run(13)).toEqual({ handled: 0, stuck: 6 })
      expect(await snapshot(code)).toEqual(locked)
      expect(await differences()).toMatchObject(
        requests.map(() => ({ type: 'orphaned_lock', claimed: false }))
      )

      // One is sent again after all, which leaves five
      await withTx(t.db, requests[0])
      expect(await run(13)).toEqual({ handled: 6, stuck: 0 })
      expect(await snapshot(code)).toEqual({
        'USD|available': 990_00n,
        'USD|locked': 10_00n,
      })
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('are told from few only when all of them were read', async () => {
      const { code } = await orphan(6)
      // A run that is out of time after its first page
      const clock = Date.now
      const ask = tigerBeetle.queryTransfers
      let spent = 0
      vi.spyOn(Date, 'now').mockImplementation(() => clock() + spent)
      vi.spyOn(tigerBeetle, 'queryTransfers').mockImplementation(
        async (filter) => {
          if (filter.limit !== 200) return ask(filter)
          spent = 60 * MINUTE
          // The fund, and three of the locks
          return (await ask(filter)).slice(0, 10)
        }
      )
      await sweep(t.db, {
        now: new Date(clock() + 2 * MINUTE),
        budgetMs: 1_000,
      })
      vi.restoreAllMocks()
      expect(await differences()).toHaveLength(3)
      expect((await t.db.select().from(ledgerSweep))[0].comparedAt).toBeNull()

      await run()
      expect(await differences()).toHaveLength(6)
      expect((await snapshot(code))['USD|locked']).toBe(60_00n)
    })

    it('do not count when Postgres does not know whose they are', async () => {
      const { id, code } = await customer()
      const strangers = []
      for (let index = 0; index < 6; index += 1) {
        const stranger = await customer()
        await loseCommit(withdraw(stranger.id, 10_00n))
        strangers.push(stranger.code)
      }
      // As in a Postgres that is older than these customers
      const client = await t.pool.connect()
      await client.query('SET session_replication_role = replica')
      await client.query(
        `DELETE FROM ledger_entries WHERE account_id IN
           (SELECT id FROM ledger_accounts WHERE code = ANY($1))`,
        [strangers]
      )
      await client.query('DELETE FROM ledger_accounts WHERE code = ANY($1)', [
        strangers,
      ])
      client.release(true)

      await loseCommit(withdraw(id, 400_00n))
      await run()
      expect(await snapshot(code)).toEqual(FREE)
      expect(
        (await differences()).every(({ type }) => type !== 'orphaned_lock')
      ).toBe(true)
    })

    it('are given back when a person says so', async () => {
      const { code } = await orphan(6)
      await run()
      expect(await giveBackLocks(t.db, new Date(), undefined, 6)).toBe(6)
      expect(await snapshot(code)).toEqual(FREE)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })
  })

  describe('a Postgres that went back to a backup', () => {
    it('gives back only what nothing was decided about since', async () => {
      const { id, code } = await customer()
      const { name, url } = t
      await t.pool.end()
      const backup = await createTestDb({ template: name })
      const live = createPool(url)
      t = { ...backup, db: createDb(live) }
      setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => now })
      const made = await withTx(t.db, withdraw(id, 100_00n))
      const paid = await submitted(id)
      const order = await withTx(t.db, place('buy', id))
      await withTx(t.db, (tx) =>
        submitOrder(tx, { aggregateId: order.id } as OutboxEvent)
      )
      const before = await snapshot(code)
      await live.end()

      t = backup
      await t.pool.query(`DROP DATABASE "${name}"`)
      await t.pool.query('ALTER TABLE ledger_store DISABLE TRIGGER USER')
      await t.pool.query(
        `UPDATE ledger_store SET database =
           (SELECT s.system_identifier || '/' || d.oid
              FROM pg_control_system() s, pg_database d
             WHERE d.datname = current_database())`
      )
      await run()
      // Two of them moved on: one is with the bank, one with the broker
      const moved = [
        {
          type: 'only_in_tigerbeetle',
          kind: 'trade.buy.locked',
          reference: order.id,
          claimed: false,
        },
        {
          type: 'only_in_tigerbeetle',
          kind: 'withdrawal.locked',
          reference: paid,
          claimed: false,
        },
      ]
      // The third may be a lost request, or one that Postgres forgot
      const third = {
        type: 'orphaned_lock',
        kind: 'withdrawal.locked',
        reference: made.id,
        claimed: false,
      }
      expect(await differences()).toHaveLength(3)
      expect(await differences()).toEqual(
        expect.arrayContaining([...moved, third])
      )
      expect(await snapshot(code)).toEqual(before)

      // A person has looked, and says that it never left
      await trustPostgres(t.db)
      expect(await giveBackLocks(t.db, new Date(), undefined, 1)).toBe(1)
      expect(await differences()).toEqual(moved)
      expect(await snapshot(code)).toEqual({
        'USD|available': before['USD|available'] + 100_00n,
        'USD|locked': before['USD|locked'] - 100_00n,
      })
      const [lock] = await t.db
        .select()
        .from(ledgerJournals)
        .where(eq(ledgerJournals.kind, 'withdrawal.locked.reverted'))
      expect(lock.reference).toBe(made.id)

      // The claim looks for itself, whatever the difference says
      const [paidLock] = await t.db
        .update(ledgerDifferences)
        .set({ type: 'orphaned_lock' })
        .where(eq(ledgerDifferences.reference, paid))
        .returning()
      await expect(
        withTx(t.db, (tx) => claim(tx, paidLock, now))
      ).rejects.toBeInstanceOf(NotOrphanedError)
    })
  })

  describe('a standby that took over', () => {
    /** Postgres goes on under another timeline, as after a failover. */
    const failOver = () =>
      t.db
        .update(ledgerSweep)
        .set({ postgres: sql`${thisPostgres} || ' before'` })

    it('gives nothing back until a person has looked, and then goes on', async () => {
      const { id, code } = await customer()
      await loseCommit(withdraw(id, 400_00n))
      await failOver()
      await run()
      await run(13)
      expect((await snapshot(code))['USD|locked']).toBe(400_00n)
      const { groups } = await openDifferences(t.db, new Date())
      expect(groups).toMatchObject([
        {
          type: 'orphaned_lock',
          count: 1,
          description: expect.stringContaining('a standby took over'),
        },
      ])

      await trustPostgres(t.db)
      await run()
      expect(await snapshot(code)).toEqual(FREE)
    })

    it('is seen by the claim, also when it comes after the comparison', async () => {
      const { id, code } = await customer()
      await loseCommit(withdraw(id, 400_00n))
      await compareAll(t.db, new Date(Date.now() + 2 * MINUTE))
      await failOver()
      expect(await giveBackLocks(t.db, new Date())).toBe(0)
      expect((await snapshot(code))['USD|locked']).toBe(400_00n)
    })

    it('shows a person also the lock of a second ago', async () => {
      const { id } = await customer()
      await run()
      await loseCommit(withdraw(id, 400_00n))
      await failOver()
      await compareAll(t.db, new Date(), undefined, { youngToo: true })
      expect(await orphanedLocks(t.db, 9)).toHaveLength(1)
    })

    it('still ends what was claimed before it', async () => {
      const { id, code } = await customer()
      await loseCommit(withdraw(id, 400_00n))
      await compareAll(t.db, new Date(Date.now() + 2 * MINUTE))
      const [lock] = await orphanedLocks(t.db, 1)
      await withTx(t.db, (tx) => claim(tx, lock, now))
      await failOver()
      await run()
      expect(await snapshot(code)).toEqual(FREE)
    })
  })

  describe('every other difference', () => {
    it('only in TigerBeetle: it ends when the step runs again', async () => {
      const { id, code } = await customer()
      const paid = await submitted(id)
      await loseCommit(settle(paid))
      const before = await snapshot(code)

      expect(await run()).toEqual({ handled: 1, stuck: 0 })
      expect(await run(11)).toEqual({ handled: 0, stuck: 0 })
      expect(await run(12)).toEqual({ handled: 0, stuck: 1 })
      expect(await differences()).toEqual([
        {
          type: 'only_in_tigerbeetle',
          kind: 'withdrawal.settled',
          reference: paid,
          claimed: false,
        },
      ])
      expect(await snapshot(code)).toEqual(before)
      expect(await count(ledgerJournals)).toBe(3)

      await withTx(t.db, settle(paid))
      expect(await run(12)).toEqual({ handled: 1, stuck: 0 })
      expect(await differences()).toEqual([])
    })

    it('only in Postgres: a lock, a fill and its settlement', async () => {
      const { id, code } = await customer()
      const order = await placeTestOrder(t, {
        now,
        customerId: id,
        stuck: false,
      })
      const before = await snapshot(code)
      const chains: Leg[][] = []
      forgetNextChain(chains)
      const { id: withdrawal } = await withTx(t.db, withdraw(id, 400_00n))
      forgetNextChain(chains)
      await withTx(t.db, async (tx) =>
        applyBrokerOrder(tx, (await lockOrder(tx, order.id))!, {
          ref: order.providerRef!,
          status: 'partially_filled',
          reason: null,
          fills: [
            {
              fillId: 'one',
              quantity: order.quantity / 2n,
              price: order.limitPrice!,
              executedAt: now,
              settlesAt: now,
            },
          ],
        })
      )
      // It committed, so it does not have to be old
      expect(await run(0)).toEqual({ handled: 3, stuck: 0 })
      const [fill] = await t.db.select().from(orderFills)
      const all = [
        { kind: 'trade.buy.filled', reference: fill.id },
        { kind: 'trade.settled', reference: fill.id },
        { kind: 'withdrawal.locked', reference: withdrawal },
      ].map((name) => ({ type: 'only_in_postgres', ...name, claimed: false }))
      expect(await differences()).toEqual(all)
      expect(await run(10)).toEqual({ handled: 0, stuck: 3 })
      expect(await differences()).toEqual(all)
      expect(await snapshot(code)).toEqual(before)

      // It was another TigerBeetle, and the right one is back
      for (const batch of chains) await tigerBeetle.createTransfers(batch)
      expect(await run(10)).toEqual({ handled: 3, stuck: 0 })
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('different entries: the lock is not given back', async () => {
      const { id, code } = await customer()
      const key = crypto.randomUUID()
      await loseCommit(withdraw(id, 400_00n, key))
      const reference = requestRecordId('transfers', id, key)
      await withTx(t.db, async (tx) => {
        const lock = withdrawalLocked({
          transferId: reference,
          customerId: id,
          asset: 'USD',
          amount: 401_00n,
        })
        const accounts = await accountsOf(tx, lock.entries)
        const { journal } = await insertJournal(tx, lock)
        await insertEntries(
          tx,
          lock.entries.map((entry) => ({
            journalId: journal.id,
            entry,
            account: accounts.get(entry.account)!,
          }))
        )
      })
      await run()
      await run(20)
      expect(await differences()).toEqual([
        {
          type: 'different_entries',
          kind: 'withdrawal.locked',
          reference,
          claimed: false,
        },
      ])
      expect(await snapshot(code)).toEqual(LOCKED)
      expect(await health(t.db)).toMatchObject({ ok: false })
    })
  })

  describe('what it has looked at', () => {
    it('does not run ahead of the clock of TigerBeetle', async () => {
      const { id, code } = await customer()
      const DAY = 24 * 60
      // This server is a day ahead, then a day behind
      await run(DAY)
      await run(-DAY)
      await loseCommit(withdraw(id, 400_00n))
      await run(-DAY)
      expect(await snapshot(code)).toEqual(LOCKED)
      await run(DAY)
      expect(await snapshot(code)).toEqual(FREE)
    })

    it('stays looked at for a run whose clock is behind', async () => {
      const { id } = await customer()
      await loseCommit(settle(await submitted(id)))
      // Something after it, so that the position is past it
      await customer()
      const clock = Date.now
      const ask = tigerBeetle.queryTransfers
      let spent = 0
      vi.spyOn(Date, 'now').mockImplementation(() => clock() + spent)
      vi.spyOn(tigerBeetle, 'queryTransfers').mockImplementation(
        async (filter) => {
          const page = await ask(filter)
          // Out of time once the first page is done, before the turns
          if (filter.limit !== 200) spent = 60 * MINUTE
          return page
        }
      )
      const now = new Date(clock() + 61_000)
      await sweep(t.db, { now, budgetMs: 1_000 })
      vi.restoreAllMocks()
      expect(await differences()).toHaveLength(1)

      await sweep(t.db, {
        now: new Date(clock() + 50_000),
        budgetMs: 60_000,
      })
      expect(await differences()).toHaveLength(1)
    })

    it('has a transaction in it that began before and commits after', async () => {
      // Two, since the withdrawals of one customer go one after the other
      const [{ id }, other] = [await customer(), await customer()]
      forgetNextChain()
      const commit = await holdOpen(withdraw(id, 400_00n))
      await withTx(t.db, withdraw(other.id, 100_00n))
      expect(await run()).toEqual({ handled: 0, stuck: 0 })
      await commit()
      await run()
      expect(await differences()).toMatchObject([{ type: 'only_in_postgres' }])
    })

    it('has to be there still: a TigerBeetle that lost data gives nothing back', async () => {
      const { id, code } = await customer()
      await run()
      const [{ transfersTo }] = await t.db.select().from(ledgerSweep)
      await loseCommit(withdraw(id, 400_00n))
      await t.db.update(ledgerSweep).set({ transfersTo: transfersTo + 1n })
      await expect(run()).rejects.toThrow('It lost data')
      expect(await snapshot(code)).toEqual(LOCKED)
      await t.db.update(ledgerSweep).set({ transfersTo })
      await run()
      expect(await snapshot(code)).toEqual(FREE)
    })

    it('is looked at once by runs that overlap', async () => {
      const { id, code } = await customer()
      const requests = Array.from({ length: 5 }, () => withdraw(id, 10_00n))
      for (const request of requests) await loseCommit(request)
      const runs = await Promise.all([run(), run(), run(), run()])
      await run()
      // Each lock is found once and given back once
      expect(runs.reduce((sum, { handled }) => sum + handled, 0)).toBe(10)
      expect(await count(ledgerJournals)).toBe(2 + 2 * 5)
      expect(await snapshot(code)).toEqual(FREE)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })
  })

  describe('what staff read', () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE)
    /** The page of the ledger, and the count of the home, at a time. */
    const read = async (minutes: number) => ({
      page: await ledgerHealthView(t.db, at(minutes)),
      home: await opsOverview(t.db, {
        viewerId: 'nobody',
        permissions: ['ops:ledger:read'],
        now: at(minutes),
      }),
    })

    it('that the two agree, and when they were compared', async () => {
      await customer()
      const before = await read(0)
      expect(before.page.tigerBeetle?.comparedAt).toBeNull()
      await run()
      const { page, home } = await read(2)
      expect(page).toMatchObject({
        balanced: true,
        summary:
          'The ledger balances, and every balance in TigerBeetle agrees with its entries.',
        tigerBeetle: { comparedAt: expect.any(String), differences: [] },
      })
      expect(home.ledger).toEqual({ stuck: 0 })
    })

    it('a difference of each kind, what is worst first', async () => {
      const { id } = await customer()
      const paid = await submitted(id)
      await loseCommit(settle(paid))
      const requests = Array.from({ length: 6 }, () => withdraw(id, 10_00n))
      for (const request of requests) await loseCommit(request)
      forgetNextChain()
      await withTx(t.db, withdraw(id, 5_00n))
      await run()

      const { page, home } = await read(5)
      expect(page.balanced).toBe(false)
      expect(page.summary).toContain(
        '8 journals are not the same in TigerBeetle and Postgres'
      )
      const groups = page.tigerBeetle!.differences
      expect(groups.map(({ type, count }) => [type, count])).toEqual([
        ['only_in_postgres', 1],
        ['only_in_tigerbeetle', 1],
        ['orphaned_lock', 6],
      ])
      expect(groups[1].journals).toMatchObject([
        { kind: 'withdrawal.settled', reference: paid, isStuck: false },
      ])
      expect(groups[2].description).toContain('more than 5 of these at once')
      expect(groups[2].whatToDo).toContain('restored from a backup')
      expect(home.ledger).toEqual({ stuck: 0 })

      const later = await read(12)
      expect(later.home.ledger).toEqual({ stuck: 8 })
      expect(
        later.page.tigerBeetle!.differences.every(({ journals }) =>
          journals.every(({ isStuck }) => isStuck)
        )
      ).toBe(true)
    })

    it('that a lock is on its way back, when the sweeper died on it', async () => {
      const { id } = await customer()
      await loseCommit(withdraw(id, 400_00n))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(tigerBeetle, 'createTransfers').mockRejectedValueOnce(
        new Error('killed')
      )
      await run()
      const [group] = (await read(2)).page.tigerBeetle!.differences
      expect(group.description).toContain('on its way back to the customer')
    })

    it('nothing of it without the permission to read the ledger', async () => {
      const home = await opsOverview(t.db, {
        viewerId: 'nobody',
        permissions: ['ops:console:access'],
        now: at(0),
      })
      expect(home.ledger).toBeUndefined()
    })
  })
})
