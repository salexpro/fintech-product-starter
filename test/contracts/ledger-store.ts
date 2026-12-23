import { eq, sql } from 'drizzle-orm'
import fc from 'fast-check'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { customerAccountCode, PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import { createBook, InsufficientBalanceError } from '~domain/ledger/book'
import {
  buildJournal,
  credit,
  debit,
  reverseJournal,
  type Journal,
} from '~domain/ledger/journal'
import {
  burnConfirmed,
  burnLocked,
  burnReserved,
  burnSubmitted,
  buyFilled,
  buyLocked,
  buyReleased,
  depositInitiated,
  depositSettled,
  mintConfirmed,
  mintLocked,
  mintReserved,
  mintSubmitted,
  sellFilled,
  sellLocked,
  tradeSettled,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { orderNotional } from '~domain/orders/limits'
import { withTx } from '~server/db/client'
import { ledgerEntries, ledgerJournals } from '~server/db/schema'
import {
  balanceOf,
  balances,
  customerBalances,
  health,
  InsufficientFundsError,
  JournalConflictError,
  JournalNotNewError,
  openCustomerAccount,
  post,
  posted,
  postNew,
  UnknownAccountError,
} from '~server/ledger'
import { uuidV5 } from '~server/outbox/event-id'
import type { TestDb } from '~test/setup/test-db'
import { aboutOf, ledgerActions } from '~test/setup/test-ledger'

/**
 * The contract every ledger store keeps (src/server/ledger/port.ts), as
 * one test suite: everything a caller can see. Each store runs it with
 * LEDGER_STORE set to its name, on databases of its own:
 *
 *   describeLedgerStore('Postgres', { createDb: createTestDb })
 *
 * How a store keeps it is in the tests next to its code.
 */
export interface LedgerStoreHarness {
  /** A database with the reference data and no journal, on this store. */
  createDb(options?: { poolMax?: number }): Promise<TestDb>
}

const { bank, clearing } = PLATFORM_ACCOUNTS

const lockOf = (customerId: string, amount: bigint) =>
  withdrawalLocked({
    transferId: randomUUID(),
    customerId,
    asset: 'USD',
    amount,
  })

export function describeLedgerStore(
  name: string,
  { createDb }: LedgerStoreHarness
) {
  describe(`the ledger in ${name}`, () => {
    let t: TestDb
    const { postOne, newCustomer, snapshot, count } = ledgerActions(() => t)

    beforeAll(async () => {
      t = await createDb({ poolMax: 20 })
    })

    afterAll(() => t?.close())

    describe('post', () => {
      it('writes the journal, its entries and the balances together', async () => {
        const { customerId, code } = await newCustomer()
        const input = { transferId: randomUUID(), customerId, amount: 120_000n }
        const bankBefore = await balanceOf(t.db, bank.code, 'USD', 'pending')

        const { journal, replayed } = await postOne(depositInitiated(input))

        expect(replayed).toBe(false)
        expect(journal).toMatchObject({
          kind: 'deposit.initiated',
          reference: input.transferId,
          uniqHash: depositInitiated(input).uniqHash,
          reversesJournalId: null,
        })
        const entries = await t.db
          .select()
          .from(ledgerEntries)
          .where(eq(ledgerEntries.journalId, journal.id))
        expect(entries).toHaveLength(2)
        expect(entries.every((entry) => entry.amount === 120_000n)).toBe(true)
        expect(await snapshot(code)).toEqual({ 'USD|pending': 120_000n })
        expect(await balanceOf(t.db, bank.code, 'USD', 'pending')).toBe(
          bankBefore + 120_000n
        )
      })

      it('returns the same journal on replay and changes nothing', async () => {
        const { customerId, code } = await newCustomer()
        const journal = depositInitiated({
          transferId: randomUUID(),
          customerId,
          amount: 5_000n,
        })

        const first = await postOne(journal)
        const journalsBefore = await count(ledgerJournals)
        const entriesBefore = await count(ledgerEntries)
        const balancesBefore = await snapshot(code)

        const second = await postOne(journal)
        // And again inside one transaction, twice
        const third = await withTx(t.db, async (tx) => {
          await post(tx, aboutOf(journal), journal)
          return (await post(tx, aboutOf(journal), journal))[0]
        })

        expect(second.replayed).toBe(true)
        expect(third.replayed).toBe(true)
        expect(second.journal).toEqual(first.journal)
        expect(third.journal.id).toBe(first.journal.id)
        expect(await count(ledgerJournals)).toBe(journalsBefore)
        expect(await count(ledgerEntries)).toBe(entriesBefore)
        expect(await snapshot(code)).toEqual(balancesBefore)
      })

      it('posts once when the same journal arrives 12 times at once', async () => {
        const { customerId, code } = await newCustomer()
        const journal = depositInitiated({
          transferId: randomUUID(),
          customerId,
          amount: 7_700n,
        })

        const results = await Promise.all(
          Array.from({ length: 12 }, () => postOne(journal))
        )

        expect(results.filter((result) => !result.replayed)).toHaveLength(1)
        expect(new Set(results.map((result) => result.journal.id)).size).toBe(1)
        expect(await snapshot(code)).toEqual({ 'USD|pending': 7_700n })
      })

      it('refuses the same event with other amounts', async () => {
        const { customerId, code } = await newCustomer()
        const transferId = randomUUID()
        await postOne(
          depositInitiated({ transferId, customerId, amount: 5_000n })
        )

        const attempt = postOne(
          depositInitiated({ transferId, customerId, amount: 5_001n })
        )
        await expect(attempt).rejects.toThrow(JournalConflictError)
        await expect(attempt).rejects.toMatchObject({
          reason: 'DIFFERENT_ENTRIES',
        })
        expect(await snapshot(code)).toEqual({ 'USD|pending': 5_000n })
      })

      it('refuses a journal whose hash does not match its entries', async () => {
        const { customerId } = await newCustomer()
        const real = depositInitiated({
          transferId: randomUUID(),
          customerId,
          amount: 5_000n,
        })
        const forged = { ...real, uniqHash: 'a'.repeat(64) }
        await expect(postOne(forged)).rejects.toThrow(JournalConflictError)
      })

      it('refuses an account that does not exist and keeps nothing', async () => {
        const journalsBefore = await count(ledgerJournals)
        const attempt = postOne(
          depositInitiated({
            transferId: randomUUID(),
            customerId: randomUUID(), // never opened
            amount: 100n,
          })
        )
        await expect(attempt).rejects.toThrow(UnknownAccountError)
        expect(await count(ledgerJournals)).toBe(journalsBefore)
      })

      it('refuses to overdraw, says what was missing and keeps nothing', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const journalsBefore = await count(ledgerJournals)

        const error = await postOne(
          withdrawalLocked({
            transferId: randomUUID(),
            customerId,
            asset: 'USD',
            amount: 10_001n,
          })
        ).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(InsufficientFundsError)
        expect(error).toMatchObject({
          account: code,
          asset: 'USD',
          bucket: 'available',
          balance: 10_000n,
          needed: 10_001n,
        })
        expect(await count(ledgerJournals)).toBe(journalsBefore)
        expect(await snapshot(code)).toEqual({ 'USD|available': 10_000n })
      })

      it('leaves the transaction usable after a refused journal', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const tooMuch = withdrawalLocked({
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
          amount: 99_999n,
        })
        const fits = withdrawalLocked({
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
          amount: 4_000n,
        })

        await withTx(t.db, async (tx) => {
          await expect(post(tx, aboutOf(tooMuch), tooMuch)).rejects.toThrow(
            InsufficientFundsError
          )
          await post(tx, aboutOf(fits), fits)
        })

        expect(await snapshot(code)).toEqual({
          'USD|available': 6_000n,
          'USD|locked': 4_000n,
        })
      })

      it('moves the money once when a run is lost before its commit and comes again', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const lock = withdrawalLocked({
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
          amount: 4_000n,
        })
        const journalsBefore = await count(ledgerJournals)
        await expect(
          withTx(t.db, async (tx) => {
            await post(tx, aboutOf(lock), lock)
            throw new Error('the commit was lost')
          })
        ).rejects.toThrow('the commit was lost')
        expect(await count(ledgerJournals)).toBe(journalsBefore)

        expect((await postOne(lock)).replayed).toBe(false)
        expect((await postOne(lock)).replayed).toBe(true)
        expect(await snapshot(code)).toEqual({
          'USD|available': 6_000n,
          'USD|locked': 4_000n,
        })
      })

      it('takes a refused journal later, once the funds are there', async () => {
        const { customerId, code } = await newCustomer(1_000n)
        const late = lockOf(customerId, 3_000n)
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await expect(postOne(late)).rejects.toThrow(InsufficientFundsError)
        }
        const deposit = { transferId: randomUUID(), customerId, amount: 5_000n }
        await postOne(depositInitiated(deposit))
        await postOne(depositSettled(deposit))

        expect((await postOne(late)).replayed).toBe(false)
        expect((await postOne(late)).replayed).toBe(true)
        expect(await snapshot(code)).toEqual({
          'USD|available': 3_000n,
          'USD|locked': 3_000n,
        })
      })

      it('lets a net position account go negative, and only that one', async () => {
        const { customerId } = await newCustomer(100_000n)
        const before = await balanceOf(t.db, clearing.code, 'USD', 'due')
        await postOne(
          buyLocked({ orderId: randomUUID(), customerId, amount: 50_000n })
        )
        await postOne(
          buyFilled({
            fillId: randomUUID(),
            customerId,
            symbol: 'ACME',
            quantity: 1_000_000n,
            amount: 3_000n, // one share at 30.0000
          })
        )
        expect(await balanceOf(t.db, clearing.code, 'USD', 'due')).toBe(
          before - 3_000n
        )
      })
    })

    describe('post, with several journals', () => {
      it('takes each one against what the ones before it left', async () => {
        const { customerId, code } = await newCustomer()
        const deposit = { transferId: randomUUID(), customerId, amount: 9_000n }
        const journals = [
          depositInitiated(deposit),
          depositSettled(deposit),
          lockOf(customerId, 9_000n),
        ]

        const results = await withTx(t.db, (tx) =>
          post(tx, aboutOf(journals[0]), ...journals)
        )

        expect(results.map((result) => result.replayed)).toEqual([
          false,
          false,
          false,
        ])
        expect(results.map((result) => result.journal.uniqHash)).toEqual(
          journals.map((journal) => journal.uniqHash)
        )
        expect(await snapshot(code)).toEqual({ 'USD|locked': 9_000n })
        expect((await health(t.db)).ok).toBe(true)
      })

      it('takes the others back when one is refused, and leaves the transaction usable', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const [first, second] = [
          lockOf(customerId, 4_000n),
          lockOf(customerId, 5_000n),
        ]
        const tooMuch = lockOf(customerId, 1_001n)
        const journalsBefore = await count(ledgerJournals)

        await withTx(t.db, async (tx) => {
          await expect(
            post(tx, aboutOf(first), first, second, tooMuch)
          ).rejects.toMatchObject({
            name: 'InsufficientFundsError',
            account: code,
            bucket: 'available',
            // What the two before it left
            balance: 1_000n,
            needed: 1_001n,
          })
          await post(tx, aboutOf(second), second)
        })

        expect(await count(ledgerJournals)).toBe(journalsBefore + 1)
        expect(await snapshot(code)).toEqual({
          'USD|available': 5_000n,
          'USD|locked': 5_000n,
        })
      })

      it('takes the others back when one collides with a journal posted before', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const input = {
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
        } as const
        await postOne(withdrawalLocked({ ...input, amount: 1_000n }))

        const fits = lockOf(customerId, 2_000n)
        const other = withdrawalLocked({ ...input, amount: 1_001n })
        await expect(
          withTx(t.db, (tx) => post(tx, aboutOf(fits), fits, other))
        ).rejects.toMatchObject({ reason: 'DIFFERENT_ENTRIES' })
        expect(await snapshot(code)).toEqual({
          'USD|available': 9_000n,
          'USD|locked': 1_000n,
        })
      })

      it('refuses a balance below zero on the way, though the last one covers it', async () => {
        const { customerId, code } = await newCustomer()
        const deposit = { transferId: randomUUID(), customerId, amount: 9_000n }

        await expect(
          withTx(t.db, (tx) =>
            post(
              tx,
              { type: 'transfer', id: deposit.transferId },
              lockOf(customerId, 9_000n),
              depositInitiated(deposit),
              depositSettled(deposit)
            )
          )
        ).rejects.toThrow(InsufficientFundsError)
        expect(await snapshot(code)).toEqual({})
      })

      it('moves only what is new when some of them are in already', async () => {
        const { customerId, code } = await newCustomer()
        const deposit = { transferId: randomUUID(), customerId, amount: 9_000n }
        const [initiated, settled] = [
          depositInitiated(deposit),
          depositSettled(deposit),
        ]
        const first = await postOne(initiated)

        const again = await withTx(t.db, (tx) =>
          post(tx, aboutOf(initiated), initiated, settled, settled)
        )

        expect(again.map((result) => result.replayed)).toEqual([
          true,
          false,
          true,
        ])
        expect(again[0].journal).toEqual(first.journal)
        expect(await snapshot(code)).toEqual({ 'USD|available': 9_000n })
      })

      it('posts nothing for none', async () => {
        const journalsBefore = await count(ledgerJournals)
        const about = { type: 'transfer', id: randomUUID() } as const
        expect(await withTx(t.db, (tx) => post(tx, about))).toEqual([])
        expect(await count(ledgerJournals)).toBe(journalsBefore)
      })

      it('takes a hundred of them in one call', async () => {
        const { customerId, code } = await newCustomer()
        const deposits = Array.from({ length: 100 }, () =>
          depositInitiated({ transferId: randomUUID(), customerId, amount: 1n })
        )
        await withTx(t.db, (tx) => post(tx, aboutOf(deposits[0]), ...deposits))
        expect(await snapshot(code)).toEqual({ 'USD|pending': 100n })
        expect(await count(ledgerEntries)).toBeGreaterThanOrEqual(200)
      })
    })

    describe('postNew', () => {
      it('posts a lock, and refuses it once it is there, given back or not', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const lock = lockOf(customerId, 4_000n)
        await withTx(t.db, (tx) => postNew(tx, aboutOf(lock), lock))
        expect(await snapshot(code)).toEqual({
          'USD|available': 6_000n,
          'USD|locked': 4_000n,
        })

        const again = () =>
          withTx(t.db, (tx) => postNew(tx, aboutOf(lock), lock))
        await expect(again()).rejects.toThrow(JournalNotNewError)
        await postOne(reverseJournal(lock))
        await expect(again()).rejects.toThrow(JournalNotNewError)
        expect(await snapshot(code)).toEqual({ 'USD|available': 10_000n })
      })

      it('refuses a lock under the same reference with another amount', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const order = { orderId: randomUUID(), customerId }
        const about = { type: 'order', id: order.orderId } as const
        await withTx(t.db, (tx) =>
          postNew(tx, about, buyLocked({ ...order, amount: 1_000n }))
        )
        await expect(
          withTx(t.db, (tx) =>
            postNew(tx, about, buyLocked({ ...order, amount: 1_001n }))
          )
        ).rejects.toThrow(JournalNotNewError)
        expect((await snapshot(code))['USD|locked']).toBe(1_000n)
      })

      it('says it is short of funds as post does', async () => {
        const { customerId } = await newCustomer(100n)
        const lock = lockOf(customerId, 101n)
        await expect(
          withTx(t.db, (tx) => postNew(tx, aboutOf(lock), lock))
        ).rejects.toThrow(InsufficientFundsError)
      })
    })

    describe('posted', () => {
      it('names those that are in, in the order asked, undone or not', async () => {
        const { customerId } = await newCustomer()
        const deposit = { transferId: randomUUID(), customerId, amount: 9_000n }
        const steps = [depositInitiated(deposit), depositSettled(deposit)]
        const about = aboutOf(steps[0])
        const kinds = () =>
          withTx(t.db, async (tx) =>
            (await posted(tx, about, ...steps)).map((journal) => journal.kind)
          )

        expect(await kinds()).toEqual([])
        await postOne(steps[0])
        expect(await kinds()).toEqual(['deposit.initiated'])
        await postOne(steps[1])
        expect(await kinds()).toEqual(['deposit.initiated', 'deposit.settled'])
        await postOne(reverseJournal(steps[1]))
        expect(await kinds()).toEqual(['deposit.initiated', 'deposit.settled'])
        expect(await withTx(t.db, (tx) => posted(tx, about))).toEqual([])
      })
    })

    describe('customerBalances', () => {
      it('reads nothing but text for an id that is not a UUID, and leaves the transaction usable', async () => {
        // It looks the account up by its code, a text column, so an odd id
        // finds nothing or is refused in code, before any query
        const after = await withTx(t.db, async (tx) => {
          expect(await customerBalances(tx, 'not-a-uuid')).toEqual([])
          await expect(
            customerBalances(tx, "'; drop table x; --")
          ).rejects.toBeInstanceOf(RangeError)
          return (await tx.execute(sql`select 1 as one`)).rows
        })
        expect(after).toEqual([{ one: 1 }])
      })

      it('lists what a customer held, with zeros, and not what was refused', async () => {
        const { customerId } = await newCustomer(5_000n)
        const none = { available: 0n, pending: 0n, locked: 0n }
        const mint = {
          conversionId: randomUUID(),
          customerId,
          usdAmount: 5_000n,
        }
        // It would move ACUSD, and is refused on the way
        await expect(
          withTx(t.db, (tx) =>
            post(
              tx,
              { type: 'conversion', id: mint.conversionId },
              mintLocked({ ...mint, conversionId: randomUUID() }),
              mintSubmitted(mint),
              mintLocked(mint)
            )
          )
        ).rejects.toThrow(InsufficientFundsError)
        expect(await customerBalances(t.db, customerId)).toEqual([
          {
            asset: { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 },
            ...none,
            available: 5_000n,
          },
        ])

        await withTx(t.db, (tx) =>
          post(
            tx,
            { type: 'conversion', id: mint.conversionId },
            mintLocked(mint),
            mintReserved(mint),
            mintSubmitted(mint)
          )
        )
        const held = await customerBalances(t.db, customerId)
        expect(
          held.map(({ asset, ...figures }) => [asset.code, figures])
        ).toEqual([
          ['USD', none],
          ['ACUSD', { ...none, pending: 50_000_000n }],
        ])
      })
    })

    describe('revert', () => {
      it('restores every balance exactly and links to the original', async () => {
        const { customerId, code } = await newCustomer(80_000n)
        const input = {
          conversionId: randomUUID(),
          customerId,
          usdAmount: 30_000n,
        }
        const steps = [mintLocked, mintReserved, mintSubmitted]
        const platformBefore = await Promise.all(
          Object.values(PLATFORM_ACCOUNTS).map((account) =>
            snapshot(account.code)
          )
        )
        const customerBefore = await snapshot(code)

        const posted = []
        for (const step of steps) posted.push(await postOne(step(input)))
        expect(await snapshot(code)).toEqual({
          'USD|available': 50_000n,
          'ACUSD|due': 300_000_000n,
        })

        const reverted = []
        for (const step of [...steps].reverse()) {
          reverted.push(await postOne(step.revert(input)))
        }

        expect(await snapshot(code)).toEqual(customerBefore)
        expect(
          await Promise.all(
            Object.values(PLATFORM_ACCOUNTS).map((account) =>
              snapshot(account.code)
            )
          )
        ).toEqual(platformBefore)
        expect(
          reverted.map((result) => result.journal.reversesJournalId)
        ).toEqual([...posted].reverse().map((result) => result.journal.id))
        expect(reverted[0].journal.kind).toBe(
          'conversion.mint.submitted.reverted'
        )
        expect((await health(t.db)).ok).toBe(true)
      })

      it('happens once: a second revert is a replay', async () => {
        const { customerId, code } = await newCustomer(10_000n)
        const input = {
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
          amount: 2_500n,
        } as const
        await postOne(withdrawalLocked(input))
        const first = await postOne(withdrawalLocked.revert(input))
        const second = await postOne(withdrawalLocked.revert(input))

        expect(first.replayed).toBe(false)
        expect(second.replayed).toBe(true)
        expect(await snapshot(code)).toEqual({ 'USD|available': 10_000n })
      })

      it('refuses a second, different reversal of one journal', async () => {
        const { customerId } = await newCustomer(10_000n)
        const input = {
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
          amount: 2_500n,
        } as const
        const original = withdrawalLocked(input)
        await postOne(original)
        await postOne(reverseJournal(original))

        const again = postOne(
          reverseJournal(original, { kind: 'withdrawal.settled.reverted' })
        )
        await expect(again).rejects.toMatchObject({
          reason: 'ALREADY_REVERSED',
        })
      })

      it('refuses to reverse a journal that was never posted', async () => {
        const { customerId } = await newCustomer(10_000n)
        const never = withdrawalLocked({
          transferId: randomUUID(),
          customerId,
          asset: 'USD',
          amount: 2_500n,
        })
        await expect(postOne(reverseJournal(never))).rejects.toMatchObject({
          reason: 'NOT_POSTED',
        })
      })
    })

    describe('concurrency', () => {
      it('adds up 40 deposits that land on one account at once', async () => {
        const { customerId, code } = await newCustomer()
        const bankBefore = await balanceOf(t.db, bank.code, 'USD', 'pending')

        const results = await Promise.all(
          Array.from({ length: 40 }, (_, index) =>
            postOne(
              depositInitiated({
                transferId: randomUUID(),
                customerId,
                amount: BigInt(100 + index),
              })
            )
          )
        )

        // 100 + 101 + ... + 139
        const total = 4_780n
        expect(results.every((result) => !result.replayed)).toBe(true)
        expect(await snapshot(code)).toEqual({ 'USD|pending': total })
        expect(await balanceOf(t.db, bank.code, 'USD', 'pending')).toBe(
          bankBefore + total
        )
      })

      it('lets exactly as many withdrawals through as the balance covers', async () => {
        const { customerId, code } = await newCustomer(10_000n)

        const outcomes = await Promise.allSettled(
          Array.from({ length: 25 }, () =>
            postOne(
              withdrawalLocked({
                transferId: randomUUID(),
                customerId,
                asset: 'USD',
                amount: 1_000n,
              })
            )
          )
        )

        const won = outcomes.filter((outcome) => outcome.status === 'fulfilled')
        const lost = outcomes.filter((outcome) => outcome.status === 'rejected')
        expect(won).toHaveLength(10)
        expect(lost).toHaveLength(15)
        expect(
          lost.every(
            (outcome) => outcome.reason instanceof InsufficientFundsError
          )
        ).toBe(true)
        expect(await snapshot(code)).toEqual({ 'USD|locked': 10_000n })
      })

      it('does not deadlock when journals touch the same rows in opposite order', async () => {
        const a = await newCustomer(100_000n)
        const b = await newCustomer(100_000n)
        const move = (from: string, to: string) =>
          buildJournal({
            // No template moves money between customers. Any kind does
            kind: 'withdrawal.settled',
            reference: randomUUID(),
            entries: [
              debit(from, 'USD', 'available', 10n),
              credit(to, 'USD', 'available', 10n),
            ],
          })

        const outcomes = await Promise.allSettled(
          Array.from({ length: 40 }, (_, index) =>
            postOne(
              index % 2 === 0 ? move(a.code, b.code) : move(b.code, a.code)
            )
          )
        )

        expect(
          outcomes.filter((outcome) => outcome.status === 'rejected')
        ).toEqual([])
        // 20 each way: both end where they started
        expect(await snapshot(a.code)).toEqual({ 'USD|available': 100_000n })
        expect(await snapshot(b.code)).toEqual({ 'USD|available': 100_000n })
      })

      it('does not deadlock when posts of several journals meet on the hot accounts', async () => {
        const people = [
          await newCustomer(1_000_000n),
          await newCustomer(1_000_000n),
          await newCustomer(1_000_000n),
        ]
        const book = createBook()
        for (const { customerId } of people) {
          const funding = {
            transferId: 'model',
            customerId,
            amount: 1_000_000n,
          }
          book.apply(depositInitiated(funding))
          book.apply(depositSettled(funding))
        }

        // Whole steps of the flows, each a post of its own. A mint and the
        // undoing of one take the reserve and the supply in opposite order
        const posts: Journal[][] = []
        for (let round = 0; round < 30; round += 1) {
          const { customerId } = people[round % people.length]
          const usdAmount = BigInt(100 + round)
          const failed = { conversionId: randomUUID(), customerId, usdAmount }
          const begun = [
            mintLocked(failed),
            mintReserved(failed),
            mintSubmitted(failed),
          ]
          await withTx(t.db, (tx) => post(tx, aboutOf(begun[0]), ...begun))
          for (const journal of begun) book.apply(journal)

          const mint = { conversionId: randomUUID(), customerId, usdAmount }
          const order = { orderId: randomUUID(), customerId, amount: 500n }
          const fillId = randomUUID()
          posts.push(
            [
              mintSubmitted.revert(failed),
              mintReserved.revert(failed),
              mintLocked.revert(failed),
            ],
            [
              mintLocked(mint),
              mintReserved(mint),
              mintSubmitted(mint),
              mintConfirmed(mint),
            ],
            [
              buyLocked(order),
              buyFilled({
                fillId,
                customerId,
                symbol: 'ACME',
                quantity: 100_000n,
                amount: 300n,
              }),
              tradeSettled({ fillId, side: 'buy', amount: 300n }),
              buyReleased({ ...order, amount: 200n }),
            ]
          )
        }

        const outcomes = await Promise.allSettled(
          posts.map((journals) =>
            withTx(t.db, (tx) => post(tx, aboutOf(journals[0]), ...journals))
          )
        )

        expect(
          outcomes.filter((outcome) => outcome.status === 'rejected')
        ).toEqual([])
        for (const journal of posts.flat()) book.apply(journal)
        for (const { code } of people) {
          expect(await snapshot(code)).toEqual(
            Object.fromEntries(
              [...book.balances()]
                .filter(([key]) => key.startsWith(`${code}|`))
                .map(([key, amount]) => [key.slice(code.length + 1), amount])
            )
          )
        }
        expect((await health(t.db)).ok).toBe(true)
      })
    })

    describe('health', () => {
      it('stays clean, and matches the model, after a random run of journals', async () => {
        // A database of its own, so the model starts from the same empty state
        const own = await createDb()
        try {
          const customers = [randomUUID(), randomUUID(), randomUUID()]
          for (const customerId of customers) {
            await openCustomerAccount(own.db, customerId)
          }

          const who = fc.constantFrom(...customers)
          const cents = fc.bigInt({ min: 1n, max: 200_000n })
          const id = fc
            .integer({ min: 0, max: 24 })
            .map((n) => uuidV5(`ref_${n}`))
          const symbol = fc.constantFrom(
            'ACME' as const,
            'NOVA' as const,
            'ORBT' as const
          )
          const quantity = fc.bigInt({ min: 100_000n, max: 3_000_000n })
          const price = fc.bigInt({ min: 10_000n, max: 2_000_000n })
          const deposit = fc.record({
            transferId: id,
            customerId: who,
            amount: cents,
          })
          const withdrawal = fc.record({
            transferId: id,
            customerId: who,
            asset: fc.constantFrom('USD' as const, 'ACUSD' as const),
            amount: cents,
          })
          const conversion = fc.record({
            conversionId: id,
            customerId: who,
            usdAmount: cents,
          })
          const buy = fc.record({ orderId: id, customerId: who, amount: cents })
          const sell = fc.record({
            orderId: id,
            customerId: who,
            symbol,
            quantity,
          })
          const fill = fc.record({
            fillId: id,
            customerId: who,
            symbol,
            quantity,
            price,
          })
          // One fill to an order: its cents are its own value, rounded
          const filled = (side: 'buy' | 'sell') =>
            fill.map(({ price: at, ...rest }) => ({
              ...rest,
              amount: orderNotional(side, {
                symbol: rest.symbol,
                quantity: rest.quantity,
                price: at,
              }),
            }))

          // References repeat on purpose (25 ids), so the run also contains
          // replays and conflicting journals. Deposits are weighted up so
          // there is money to move.
          const journal: fc.Arbitrary<Journal> = fc.oneof(
            { weight: 6, arbitrary: deposit.map(depositInitiated) },
            { weight: 6, arbitrary: deposit.map(depositSettled) },
            { weight: 2, arbitrary: withdrawal.map(withdrawalLocked) },
            { weight: 2, arbitrary: withdrawal.map(withdrawalSettled) },
            { weight: 2, arbitrary: withdrawal.map(withdrawalLocked.revert) },
            { weight: 3, arbitrary: conversion.map(mintLocked) },
            { weight: 3, arbitrary: conversion.map(mintReserved) },
            { weight: 3, arbitrary: conversion.map(mintSubmitted) },
            { weight: 3, arbitrary: conversion.map(mintConfirmed) },
            { weight: 1, arbitrary: conversion.map(mintLocked.revert) },
            { weight: 2, arbitrary: conversion.map(burnLocked) },
            { weight: 2, arbitrary: conversion.map(burnReserved) },
            { weight: 2, arbitrary: conversion.map(burnSubmitted) },
            { weight: 2, arbitrary: conversion.map(burnConfirmed) },
            { weight: 3, arbitrary: buy.map(buyLocked) },
            { weight: 3, arbitrary: filled('buy').map(buyFilled) },
            { weight: 1, arbitrary: buy.map(buyReleased) },
            { weight: 2, arbitrary: sell.map(sellLocked) },
            { weight: 2, arbitrary: filled('sell').map(sellFilled) }
          )
          const sample = (length: number, seed: number) =>
            fc.sample(
              fc.array(journal, { minLength: length, maxLength: length }),
              {
                numRuns: 1,
                seed,
              }
            )[0]
          const sampled = sample(400, 20_260_417)
          // Send some journals a second time, word for word, further on
          const run = sampled.flatMap((next, index) =>
            index % 7 === 3 ? [next, sampled[index >> 1]] : [next]
          )
          // One journal in each post, and then two or three in each
          const posts = run.map((next) => [next])
          const more = sample(600, 20_260_418)
          for (let size = 2; more.length > 0; size = 5 - size) {
            posts.push(more.splice(0, size))
          }

          type Outcome = 'posted' | 'replayed'
          const book = createBook()
          const posted = new Map<string, string>() // kind|reference -> hash
          const eventOf = (next: Journal) => `${next.kind}|${next.reference}`
          const reversed = new Set<string>()
          const tally = {
            posted: 0,
            replayed: 0,
            refused: 0,
            // Posts of several journals: kept whole, and undone part way
            together: 0,
            takenBack: 0,
          }

          /** What the model says of one journal, and does to it. */
          const take = (next: Journal): Outcome | 'refused' => {
            const event = eventOf(next)
            if (posted.get(event) === next.uniqHash) return 'replayed'
            if (
              posted.has(event) ||
              (next.reverses !== undefined &&
                (![...posted.values()].includes(next.reverses) ||
                  reversed.has(next.reverses)))
            ) {
              return 'refused'
            }
            try {
              book.apply(next)
            } catch (error) {
              if (!(error instanceof InsufficientBalanceError)) throw error
              return 'refused'
            }
            posted.set(event, next.uniqHash)
            if (next.reverses) reversed.add(next.reverses)
            return 'posted'
          }

          for (const journals of posts) {
            // What the model says should happen: each after the ones before
            // it, and all of them or none
            const taken: Outcome[] = []
            let expected: Outcome[] | 'refused' = taken
            for (const next of journals) {
              const outcome = take(next)
              if (outcome === 'refused') {
                expected = 'refused'
                break
              }
              taken.push(outcome)
            }
            if (expected === 'refused') {
              for (const [index, outcome] of [...taken.entries()].reverse()) {
                if (outcome === 'replayed') continue
                const undone = journals[index]
                book.apply(reverseJournal(undone))
                posted.delete(eventOf(undone))
                if (undone.reverses) reversed.delete(undone.reverses)
              }
              if (taken.includes('posted')) tally.takenBack += 1
            } else if (taken.length > 1) {
              tally.together += 1
            }

            // What the store does
            const actual = await withTx(own.db, (tx) =>
              post(tx, aboutOf(journals[0]), ...journals)
            ).then(
              (results) =>
                results.map((result): Outcome =>
                  result.replayed ? 'replayed' : 'posted'
                ),
              (error: unknown) => {
                if (
                  error instanceof InsufficientFundsError ||
                  error instanceof JournalConflictError
                ) {
                  return 'refused' as const
                }
                throw error
              }
            )

            expect(actual, journals.map(eventOf).join(', ')).toEqual(expected)
            if (actual === 'refused') tally.refused += 1
            else for (const outcome of actual) tally[outcome] += 1
          }

          // The run exercised every outcome
          expect(tally.posted).toBeGreaterThan(50)
          expect(tally.replayed).toBeGreaterThan(0)
          expect(tally.refused).toBeGreaterThan(50)
          expect(tally.together).toBeGreaterThan(5)
          expect(tally.takenBack).toBeGreaterThan(20)

          // Every balance in the store equals the model's
          const actualBalances: Record<string, bigint> = {}
          for (const code of [
            ...customers.map(customerAccountCode),
            ...Object.values(PLATFORM_ACCOUNTS).map((account) => account.code),
          ]) {
            for (const row of await balances(own.db, code)) {
              if (row.amount === 0n) continue
              actualBalances[`${code}|${row.asset}|${row.bucket}`] = row.amount
            }
          }
          expect(actualBalances).toEqual(Object.fromEntries(book.balances()))

          const report = await health(own.db)
          expect(report).toEqual({
            ok: true,
            assetImbalances: [],
            unbalancedJournals: [],
            balanceMismatches: [],
          })
        } finally {
          await own.close()
        }
      })
    })
  })
}
