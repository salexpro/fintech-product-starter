import { eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { CreateTransferStatus } from 'tigerbeetle-node/dist/bindings.js'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import {
  buildJournal,
  reverseJournal,
  type Journal,
} from '~domain/ledger/journal'
import {
  buyLocked,
  depositInitiated,
  depositSettled,
  mintLocked,
  mintReserved,
  mintSubmitted,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { createDb, createPool, withTx } from '~server/db/client'
import {
  ledgerAccounts,
  ledgerBalances,
  ledgerJournals,
  ledgerStore,
} from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  aboutOf,
  ledgerActions,
  postJournals as post,
} from '~test/setup/test-ledger'
import {
  createTigerBeetleDb,
  onNextChain,
  tigerBeetleInfo,
  setTigerBeetleStore,
} from '~test/setup/test-tigerbeetle'
import { evictOthers } from '~test/support/tigerbeetle-clients'
import {
  startProxy,
  type TigerBeetleProxy,
} from '~test/support/tigerbeetle-proxy'

import { findAccounts, openCustomerAccount } from '../accounts'
import { chooseLedgerStore, tigerBeetleNamespace } from '../choice'
import {
  InsufficientFundsError,
  JournalNotNewError,
  LedgerAheadError,
  LedgerOutcomeUnknownError,
  PostTooLargeError,
} from '../errors'
import { health } from '../health'
import { posted, postNew } from '../post'
import { accountsOf, insertEntries, insertJournal } from '../register'
import { closeLedger, tigerBeetle } from './client'
import { namespaceTag, transferIdOf, uuidToInt } from './ids'
import { findAll } from './records'

// What can go wrong between Postgres and TigerBeetle, on a real one of
// each. What a caller sees when nothing does is in the contract
// (ledger.integration.test.ts)

let proxy: TigerBeetleProxy
let t: TestDb
const { postOne, newCustomer, snapshot, count } = ledgerActions(() => t)

const lockOf = (
  customerId: string,
  amount: bigint,
  transferId = randomUUID()
) => withdrawalLocked({ transferId, customerId, asset: 'USD', amount })
const depositOf = (customerId: string, amount: bigint) => {
  const deposit = { transferId: randomUUID(), customerId, amount }
  return [depositInitiated(deposit), depositSettled(deposit)] as const
}

/** The legs TigerBeetle holds under a journal's reference and namespace. */
const legsFor = async ({ reference }: Journal, db = t.db) =>
  findAll(tigerBeetle.queryTransfers, {
    user_data_128: uuidToInt(reference),
    user_data_64: namespaceTag(await tigerBeetleNamespace(db)),
  })

/** Posts, and loses the transaction once TigerBeetle has taken it. */
const postAndLose = async (...journals: Journal[]) => {
  const lost = new Error('the commit was lost')
  await expect(
    withTx(t.db, async (tx) => {
      await post(tx, ...journals)
      throw lost
    })
  ).rejects.toBe(lost)
}

describe.skipIf(!tigerBeetleInfo)('posting to TigerBeetle', () => {
  beforeAll(async () => {
    proxy = await startProxy(tigerBeetleInfo!.addresses)
    setTigerBeetleStore(proxy.address)
    t = await createTigerBeetleDb({ poolMax: 20 })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    proxy.lose('nothing')
  })
  afterAll(async () => {
    closeLedger()
    await proxy?.close()
    await t?.close()
  })

  describe('a refusal', () => {
    it('a refused event can succeed later, once', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 3_000n)
      for (let refusal = 0; refusal < 3; refusal += 1) {
        await expect(postOne(lock)).rejects.toThrow(InsufficientFundsError)
      }
      await withTx(t.db, (tx) => post(tx, ...depositOf(customerId, 5_000n)))
      await postOne(lock)
      await postOne(lock)

      // Three tries are spent, and the fourth is the one that exists
      const namespace = await tigerBeetleNamespace(t.db)
      expect((await legsFor(lock)).map(({ id }) => id)).toEqual([
        transferIdOf(namespace, lock, 0, 3),
      ])
      expect(await snapshot(code)).toEqual({
        'USD|available': 3_000n,
        'USD|locked': 3_000n,
      })
    })

    it('spends a try of the journal that was short, and of no other', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const [fits, short] = [lockOf(customerId, 600n), lockOf(customerId, 600n)]
      await expect(
        withTx(t.db, (tx) => post(tx, fits, short))
      ).rejects.toMatchObject({ balance: 400n, needed: 600n })
      expect(await legsFor(fits)).toEqual([])

      await withTx(t.db, (tx) => post(tx, ...depositOf(customerId, 200n)))
      await withTx(t.db, (tx) => post(tx, fits, short))
      const namespace = await tigerBeetleNamespace(t.db)
      expect((await legsFor(fits))[0].id).toBe(
        transferIdOf(namespace, fits, 0, 0)
      )
      expect((await legsFor(short))[0].id).toBe(
        transferIdOf(namespace, short, 0, 1)
      )
      expect((await snapshot(code))['USD|locked']).toBe(1_200n)
    })

    it.each([
      ['with none spent', 1_000n],
      ['after a refusal', 50n],
    ])('two attempts never both exist: %s', async (_, funds) => {
      // Postgres lets one run at a time post a journal. A run whose
      // connection was lost is out of its sight, with its chain still under
      // way. Here it is a second database with the same namespace
      const other = await createTigerBeetleDb()
      try {
        const namespace = await tigerBeetleNamespace(t.db)
        await other.pool.query('ALTER TABLE ledger_store DISABLE TRIGGER USER')
        await other.db.update(ledgerStore).set({ namespace })

        for (let round = 0; round < 10; round += 1) {
          const { customerId, code } = await newCustomer(funds)
          await other.db
            .insert(ledgerAccounts)
            .values(await findAccounts(t.db, [code]))
          const lock = lockOf(customerId, 100n)
          if (funds < 100n) {
            await expect(postOne(lock)).rejects.toThrow(InsufficientFundsError)
            await withTx(t.db, (tx) => post(tx, ...depositOf(customerId, 950n)))
          }

          // Both have looked, and found nothing, before either sends
          let sending = 0
          let letGo = () => {}
          const both = new Promise<void>((resolve) => (letGo = resolve))
          const send = tigerBeetle.createTransfers
          const spy = vi
            .spyOn(tigerBeetle, 'createTransfers')
            .mockImplementation(async (batch) => {
              sending += 1
              if (sending === 2) letGo()
              await both
              return send(batch)
            })
          await Promise.all(
            [t, other].map(({ db }) => withTx(db, (tx) => post(tx, lock)))
          )
          spy.mockRestore()

          expect(await legsFor(lock)).toHaveLength(1)
          expect((await snapshot(code))['USD|locked']).toBe(100n)
        }
      } finally {
        await other.close()
      }
    })
  })

  describe('an answer that does not come', () => {
    it.each([
      ['one leg', (id: string) => [lockOf(id, 400n)]],
      [
        'a chain of several',
        (id: string) => [...depositOf(id, 50n), lockOf(id, 400n)],
      ],
    ])('a lost answer, then the same call: %s', async (_, journalsOf) => {
      const { customerId, code } = await newCustomer(1_000n)
      const journals = journalsOf(customerId)

      // TigerBeetle takes it, and the client hears nothing. It sends the
      // same ids once more, and is told that they are there. A guard alone
      // then takes the turn after it
      const sends = onNextChain(() => proxy.lose('answers'))
      const results = await withTx(t.db, (tx) => post(tx, ...journals))
      expect(sends.mock.calls.map(([batch]) => batch.length > 1)).toEqual([
        true,
        false,
      ])
      expect(results.map(({ replayed }) => replayed)).toEqual(
        journals.map(() => false)
      )
      expect((await snapshot(code))['USD|locked']).toBe(400n)

      const again = await withTx(t.db, (tx) => post(tx, ...journals))
      expect(again.every(({ replayed }) => replayed)).toBe(true)
      expect((await snapshot(code))['USD|locked']).toBe(400n)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('says that it does not know when every answer is lost, and the same call later finds out', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 400n)
      const before = await count(ledgerJournals)
      let losing: NodeJS.Timeout | undefined
      onNextChain(() => {
        proxy.lose('answers')
        // The client that comes after it hears nothing either
        losing = setInterval(() => proxy.lose('answers'), 20)
      })
      const outcome = await postOne(lock).catch((error: unknown) => error)
      clearInterval(losing)
      proxy.lose('nothing')
      expect(outcome).toBeInstanceOf(LedgerOutcomeUnknownError)
      expect(await count(ledgerJournals)).toBe(before)

      // It had happened, and only the register did not know
      expect(await legsFor(lock)).toHaveLength(1)
      await postOne(lock)
      expect(await legsFor(lock)).toHaveLength(1)
      expect(await count(ledgerJournals)).toBe(before + 1)
      expect((await snapshot(code))['USD|locked']).toBe(400n)
    })

    it('is still a refusal when the answer that was lost was one', async () => {
      const { customerId, code } = await newCustomer(100n)
      const lock = lockOf(customerId, 400n)
      onNextChain(() => proxy.lose('answers'))
      await expect(postOne(lock)).rejects.toMatchObject({
        name: 'InsufficientFundsError',
        account: code,
        balance: 100n,
        needed: 400n,
      })
      await withTx(t.db, (tx) => post(tx, ...depositOf(customerId, 300n)))
      await postOne(lock)
      expect(await snapshot(code)).toEqual({ 'USD|locked': 400n })
    })

    it.each([
      ['nothing', []],
      ['only that the chain broke', ['linked_event_failed']],
      ['less than was asked', ['created']],
      [
        'a refusal it does not expect',
        ['linked_event_failed', 'debit_account_not_found'],
      ],
      ['a refused guard', ['id_already_failed', 'linked_event_failed']],
      ['more than was asked', ['created', 'created', 'created']],
    ] as const)('is not taken for a success: %s', async (_, names) => {
      const { customerId } = await newCustomer(1_000n)
      const before = await count(ledgerJournals)
      const send = vi.spyOn(tigerBeetle, 'createTransfers').mockResolvedValue(
        names.map((name) => ({
          status: CreateTransferStatus[name],
          timestamp: 1n,
        }))
      )
      await expect(postOne(lockOf(customerId, 400n))).rejects.toThrow(
        /TigerBeetle/
      )
      expect(send).toHaveBeenCalledTimes(1)
      expect(await count(ledgerJournals)).toBe(before)
    })

    it('stops asking after a hundred refused tries', async () => {
      const { customerId } = await newCustomer(1_000n)
      const { linked_event_failed, id_already_failed } = CreateTransferStatus
      const send = vi.spyOn(tigerBeetle, 'createTransfers').mockResolvedValue([
        { status: linked_event_failed, timestamp: 1n },
        { status: id_already_failed, timestamp: 1n },
      ])
      const lock = lockOf(customerId, 400n)
      await expect(postOne(lock)).rejects.toThrow('was refused 100 times')
      // Under one guard, and each with an id of its own
      const ids = [0, 1].map(
        (leg) => new Set(send.mock.calls.map(([batch]) => batch[leg].id)).size
      )
      expect(ids).toEqual([1, 100])
      // The key of a request that took it is spent
      await expect(
        withTx(t.db, (tx) => postNew(tx, aboutOf(lock), lock))
      ).rejects.toThrow(JournalNotNewError)
    })

    it('an evicted client', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      await evictOthers()
      await postOne(lockOf(customerId, 400n))
      expect(await snapshot(code)).toEqual({
        'USD|available': 600n,
        'USD|locked': 400n,
      })
    })
  })

  describe('a commit that is lost', () => {
    it('the commit is lost after TigerBeetle took it, and the retry lands on it', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 400n)
      await postAndLose(lock)

      // TigerBeetle is ahead: the money is locked and has no record
      expect((await snapshot(code))['USD|locked']).toBe(400n)
      const { ok, balanceMismatches } = await health(t.db)
      expect(ok).toBe(false)
      expect(balanceMismatches).toEqual([
        {
          account: code,
          asset: 'USD',
          bucket: 'available',
          balance: 600n,
          entries: 1_000n,
        },
        {
          account: code,
          asset: 'USD',
          bucket: 'locked',
          balance: 400n,
          entries: 0n,
        },
      ])

      await withTx(t.db, (tx) => postNew(tx, aboutOf(lock), lock))
      expect((await snapshot(code))['USD|locked']).toBe(400n)
      expect(await legsFor(lock)).toHaveLength(1)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('lands on it with more journals than the lost run had', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const deposit = depositOf(customerId, 500n)
      const lock = lockOf(customerId, 1_500n)
      await postOne(deposit[0])
      await postAndLose(...deposit)

      const results = await withTx(t.db, (tx) => post(tx, ...deposit, lock))
      expect(results.map(({ replayed }) => replayed)).toEqual([
        true,
        false,
        false,
      ])
      expect(await snapshot(code)).toEqual({ 'USD|locked': 1_500n })
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('lands on a journal with more legs than one page of a query', async () => {
      const people = await Promise.all(
        Array.from({ length: 40 }, () => newCustomer(10n))
      )
      const journal = buildJournal({
        kind: 'withdrawal.locked',
        reference: randomUUID(),
        entries: people.flatMap(({ customerId }) => [
          ...lockOf(customerId, 1n).entries,
        ]),
      })
      await postAndLose(journal)
      await postOne(journal)
      // The 40 legs, and not one more
      expect(await legsFor(journal)).toHaveLength(40)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('lands on it from a call that was waiting for the lost one', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 400n)
      let waiting: Promise<unknown> | undefined
      onNextChain(async () => {
        // This one looks in TigerBeetle, finds nothing, and then waits for
        // the journal's row in the register
        waiting = postOne(lock)
        await vi.waitFor(async () => {
          const { rowCount } = await t.pool.query(
            `SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`
          )
          expect(rowCount).toBe(1)
        })
      })
      await postAndLose(lock)
      await waiting
      expect(await legsFor(lock)).toHaveLength(1)
      expect((await snapshot(code))['USD|locked']).toBe(400n)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('sends nothing for a run whose transaction has ended meanwhile', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 400n)
      const open = tigerBeetle.createAccounts
      await expect(
        withTx(t.db, async (tx) => {
          const { rows } = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`
          )
          vi.spyOn(tigerBeetle, 'createAccounts').mockImplementationOnce(
            async (batch) => {
              const pid = rows[0].pid
              await t.pool.query('SELECT pg_terminate_backend($1)', [pid])
              return open(batch)
            }
          )
          await post(tx, lock)
        })
      ).rejects.toThrow()
      expect(await legsFor(lock)).toEqual([])
      expect(await snapshot(code)).toEqual({ 'USD|available': 1_000n })
    })

    it('undoes what a lost run posted, once it has asked what is in', async () => {
      const { customerId, code } = await newCustomer()
      const deposit = depositOf(customerId, 500n)
      const undo = [reverseJournal(deposit[1]), reverseJournal(deposit[0])]
      await postOne(deposit[0])
      await postAndLose(deposit[1])

      /** As returnTransfer does. */
      const giveBack = () =>
        withTx(t.db, async (tx) => {
          expect(
            await posted(tx, aboutOf(deposit[0]), ...deposit)
          ).toHaveLength(2)
          await post(tx, ...undo)
        })
      await giveBack()
      await giveBack()
      expect(await snapshot(code)).toEqual({})
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('finds the reversals a lost run left as well', async () => {
      const { customerId, code } = await newCustomer()
      const deposit = depositOf(customerId, 500n)
      const undo = [reverseJournal(deposit[1]), reverseJournal(deposit[0])]
      await withTx(t.db, (tx) => post(tx, ...deposit))
      await postAndLose(...undo)
      await withTx(t.db, async (tx) => {
        expect(await posted(tx, aboutOf(deposit[0]), ...deposit)).toHaveLength(
          2
        )
        await post(tx, ...undo)
      })
      expect(await snapshot(code)).toEqual({})
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('refuses to go on when a lost run had decided something else', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 400n)
      const settled = withdrawalSettled({
        transferId: lock.reference,
        customerId,
        asset: 'USD',
        amount: 400n,
      })
      await postOne(lock)
      await postAndLose(settled)

      await expect(postOne(reverseJournal(lock))).rejects.toThrow(
        LedgerAheadError
      )
      expect(await snapshot(code)).toEqual({ 'USD|available': 600n })
      // The same decision again settles it
      await postOne(settled)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('refuses a market buy asked again after the price moved, and leaves the first lock', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const order = { orderId: randomUUID(), customerId }
      const first = buyLocked({ ...order, amount: 400n })
      await postAndLose(first)
      const before = await count(ledgerJournals)

      const moved = buyLocked({ ...order, amount: 401n })
      await expect(
        withTx(t.db, (tx) => postNew(tx, aboutOf(moved), moved))
      ).rejects.toThrow(JournalNotNewError)
      await expect(postOne(moved)).rejects.toMatchObject({
        name: 'LedgerAheadError',
        moved: ['trade.buy.locked'],
      })
      expect(await count(ledgerJournals)).toBe(before)
      expect((await snapshot(code))['USD|locked']).toBe(400n)
      await postOne(first)
    })

    it('undoes a journal once, whatever the reversal is called and filed under', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const lock = lockOf(customerId, 400n)
      await postOne(lock)
      const undo = reverseJournal(lock)
      await postAndLose(undo)

      const elsewhere = buildJournal({ ...undo, reference: randomUUID() })
      await expect(postOne(elsewhere)).rejects.toMatchObject({
        name: 'JournalConflictError',
        reason: 'OTHER_RECORD',
      })
      expect(await snapshot(code)).toEqual({ 'USD|available': 1_000n })
      await postOne(undo)
    })
  })

  describe('one cluster for several databases', () => {
    it('a copy of the database on the same cluster stays apart', async () => {
      const original = await createTigerBeetleDb()
      const inOriginal = ledgerActions(() => original)
      const { customerId, code } = await inOriginal.newCustomer(1_000n)
      await original.pool.end()
      const copy = await createTestDb({ template: original.name })
      const fresh = await createTigerBeetleDb()
      try {
        // It has the row of the original, and may not use its ledger
        await expect(chooseLedgerStore(copy.db, 'tigerbeetle')).rejects.toThrow(
          'This database is a copy'
        )
        await expect(
          withTx(copy.db, (tx) => post(tx, lockOf(customerId, 400n)))
        ).rejects.toThrow('This database is a copy')
        await expect(ledgerActions(() => copy).snapshot(code)).rejects.toThrow(
          'This database is a copy'
        )

        // Two databases made from one template have the same platform
        // accounts, and each its own balances on them
        const bank = PLATFORM_ACCOUNTS.bank.code
        expect(await ledgerActions(() => fresh).snapshot(bank)).toEqual({})
        await ledgerActions(() => fresh).newCustomer(70n)
        expect(await ledgerActions(() => fresh).snapshot(bank)).toEqual({
          'USD|available': 70n,
        })
        // So does each have a journal of its own for one reference
        const [initiated] = depositOf(customerId, 30n)
        for (const { db } of [t, fresh]) {
          await openCustomerAccount(db, customerId)
          const [result] = await withTx(db, (tx) => post(tx, initiated))
          expect(result.replayed).toBe(false)
          expect(await legsFor(initiated, db)).toHaveLength(1)
        }
        expect(await health(fresh.db)).toMatchObject({ ok: true })
      } finally {
        await Promise.all([copy.close(), fresh.close()])
        await t.pool.query(`DROP DATABASE "${original.name}"`)
      }
    })
  })

  describe('many at once', () => {
    it('a hot account under many posts at once gives the same balance as one by one', async () => {
      const [atOnce, oneByOne] = [
        await createTigerBeetleDb({ poolMax: 20 }),
        await createTigerBeetleDb(),
      ]
      try {
        const customers = Array.from({ length: 10 }, () => randomUUID())
        const posts = Array.from({ length: 150 }, (_, n) => {
          const customerId = customers[n % customers.length]
          const usdAmount = BigInt(100 + n)
          const mint = { conversionId: randomUUID(), customerId, usdAmount }
          return [
            ...depositOf(customerId, usdAmount),
            mintLocked(mint),
            mintReserved(mint),
            mintSubmitted(mint),
          ]
        })
        for (const id of customers) {
          await openCustomerAccount(atOnce.db, id)
          await openCustomerAccount(oneByOne.db, id)
        }
        const posting = posts.map((journals) =>
          withTx(atOnce.db, (tx) => post(tx, ...journals))
        )
        // The check of the ledger does not mistake what is on its way. It has
        // a connection of its own, or it would wait for all of them
        const pool = createPool(atOnce.url, { max: 1 })
        await posting[0]
        expect(await health(createDb(pool))).toMatchObject({ ok: true })
        await pool.end()
        await Promise.all(posting)
        for (const journals of posts) {
          await withTx(oneByOne.db, (tx) => post(tx, ...journals))
        }

        const codes = [
          ...Object.values(PLATFORM_ACCOUNTS).map(({ code }) => code),
          ...customers.map((id) => `cust:${id}`),
        ]
        const all = (db: TestDb) =>
          Promise.all(codes.map(ledgerActions(() => db).snapshot))
        expect(await all(atOnce)).toEqual(await all(oneByOne))
        expect(await health(atOnce.db)).toMatchObject({ ok: true })
      } finally {
        await Promise.all([atOnce.close(), oneByOne.close()])
      }
    })

    it('refuses more legs than one request takes, and keeps none of them', async () => {
      const { customerId, code } = await newCustomer(1_000n)
      const before = await count(ledgerJournals)
      // With the guard, one more than TigerBeetle takes at its default. In
      // development it takes 253
      const many = Array.from({ length: 8_189 }, () => lockOf(customerId, 1n))
      const last = lockOf(customerId, 5n)
      await withTx(t.db, async (tx) => {
        await expect(post(tx, ...many)).rejects.toThrow(PostTooLargeError)
        await post(tx, last)
      })
      expect(await count(ledgerJournals)).toBe(before + 1)
      expect(await legsFor(many[0])).toEqual([])
      expect((await snapshot(code))['USD|locked']).toBe(5n)
    })
  })

  describe('health', () => {
    it('finds a journal that TigerBeetle does not have', async () => {
      const own = await createTigerBeetleDb()
      try {
        const { newCustomer: openIn } = ledgerActions(() => own)
        const { customerId, code } = await openIn(1_000n)
        const lock = lockOf(customerId, 400n)
        await withTx(own.db, async (tx) => {
          const { journal } = await insertJournal(tx, lock)
          const accounts = await accountsOf(tx, lock.entries)
          await insertEntries(
            tx,
            lock.entries.map((entry) => ({
              journalId: journal.id,
              entry,
              account: accounts.get(entry.account)!,
            }))
          )
        })
        const { ok, balanceMismatches } = await health(own.db)
        expect(ok).toBe(false)
        expect(
          balanceMismatches.map(({ account, bucket, balance, entries }) => [
            account,
            bucket,
            balance,
            entries,
          ])
        ).toEqual([
          [code, 'available', 1_000n, 600n],
          [code, 'locked', 0n, 400n],
        ])
      } finally {
        await own.close()
      }
    })

    it('finds money of an account that an older Postgres does not know', async () => {
      const own = await createTigerBeetleDb()
      try {
        const { customerId, code } = await ledgerActions(
          () => own
        ).newCustomer()
        const [initiated] = depositOf(customerId, 500n)
        await expect(
          withTx(own.db, async (tx) => {
            await post(tx, initiated)
            throw new Error('the commit was lost')
          })
        ).rejects.toThrow('the commit was lost')
        const [{ id }] = await findAccounts(own.db, [code])
        await own.db.delete(ledgerAccounts).where(eq(ledgerAccounts.id, id))

        const { balanceMismatches } = await health(own.db)
        expect(balanceMismatches).toHaveLength(2)
        expect(balanceMismatches[1]).toEqual({
          account: `unknown:${uuidToInt(id).toString(16)}`,
          asset: 'USD',
          bucket: 'pending',
          balance: 500n,
          entries: 0n,
        })
      } finally {
        await own.close()
      }
    })
  })

  it('keeps no balance in Postgres', async () => {
    await newCustomer(1_000n)
    expect(await count(ledgerJournals)).toBeGreaterThan(0)
    expect(await t.db.select().from(ledgerBalances)).toEqual([])
  })
})
