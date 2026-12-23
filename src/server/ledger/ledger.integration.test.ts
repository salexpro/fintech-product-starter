import { and, eq, sql } from 'drizzle-orm'
import fc from 'fast-check'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { customerAccountCode, PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import { createBook, InsufficientBalanceError } from '~domain/ledger/book'
import { orderNotional } from '~domain/orders/limits'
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
import { withTx, type Tx } from '~server/db/client'
import {
  ledgerAccounts,
  ledgerBalances,
  ledgerEntries,
  ledgerJournals,
} from '~server/db/schema'
import { uuidV5 } from '~server/outbox/event-id'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { openCustomerAccount } from './accounts'
import { balanceOf, balances, customerBalances } from './balances'
import {
  InsufficientFundsError,
  JournalConflictError,
  UnknownAccountError,
} from './errors'
import { health } from './health'
import { post } from './post'

const { bank, clearing } = PLATFORM_ACCOUNTS

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

/** Posts one journal in a transaction of its own. */
const postOne = async (journal: Journal) =>
  (await withTx(t.db, (tx) => post(tx, journal)))[0]

/** A new customer with a ledger account and, if asked, settled dollars. */
async function newCustomer(usd = 0n) {
  const customerId = randomUUID()
  await openCustomerAccount(t.db, customerId)
  if (usd > 0n) {
    const funding = {
      transferId: randomUUID(),
      customerId,
      amount: usd,
    }
    await postOne(depositInitiated(funding))
    await postOne(depositSettled(funding))
  }
  return { customerId, code: customerAccountCode(customerId) }
}

const snapshot = async (code: string) =>
  Object.fromEntries(
    (await balances(t.db, code))
      .filter((row) => row.amount !== 0n)
      .map((row) => [`${row.asset}|${row.bucket}`, row.amount])
  )

const count = async (table: typeof ledgerJournals | typeof ledgerEntries) => {
  const [row] = await t.db.select({ n: sql<number>`count(*)::int` }).from(table)
  return row.n
}

const accountId = async (code: string) => {
  const [row] = await t.db
    .select({ id: ledgerAccounts.id })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.code, code))
  return row.id
}

describe('seed', () => {
  it('creates the platform accounts with their rules', async () => {
    const rows = await t.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.kind, 'platform'))
    expect(rows.map((row) => row.code).sort()).toEqual(
      Object.values(PLATFORM_ACCOUNTS)
        .map((account) => account.code)
        .sort()
    )
    const byCode = new Map(rows.map((row) => [row.code, row]))
    expect(byCode.get(bank.code)).toMatchObject({
      normalSide: 'debit',
      allowNegative: false,
    })
    expect(byCode.get(clearing.code)?.allowNegative).toBe(true)
  })
})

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

  it('opens a customer account once, however often it is asked', async () => {
    const customerId = randomUUID()
    const opened = await Promise.all(
      Array.from({ length: 8 }, () => openCustomerAccount(t.db, customerId))
    )
    expect(new Set(opened.map((account) => account.id)).size).toBe(1)
    expect(opened[0]).toMatchObject({
      kind: 'customer',
      normalSide: 'credit',
      allowNegative: false,
    })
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
      await post(tx, journal)
      return (await post(tx, journal))[0]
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
    await postOne(depositInitiated({ transferId, customerId, amount: 5_000n }))

    const attempt = postOne(
      depositInitiated({ transferId, customerId, amount: 5_001n })
    )
    await expect(attempt).rejects.toThrow(JournalConflictError)
    await expect(attempt).rejects.toMatchObject({ reason: 'DIFFERENT_ENTRIES' })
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
      await expect(post(tx, tooMuch)).rejects.toThrow(InsufficientFundsError)
      await post(tx, fits)
    })

    expect(await snapshot(code)).toEqual({
      'USD|available': 6_000n,
      'USD|locked': 4_000n,
    })
  })

  it('rolls back with the transaction around it', async () => {
    const { customerId, code } = await newCustomer(10_000n)
    await expect(
      withTx(t.db, async (tx) => {
        await post(
          tx,
          withdrawalLocked({
            transferId: randomUUID(),
            customerId,
            asset: 'USD',
            amount: 4_000n,
          })
        )
        throw new Error('later step failed')
      })
    ).rejects.toThrow('later step failed')
    expect(await snapshot(code)).toEqual({ 'USD|available': 10_000n })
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
  const lock = (customerId: string, amount: bigint) =>
    withdrawalLocked({
      transferId: randomUUID(),
      customerId,
      asset: 'USD',
      amount,
    })

  it('takes each one against what the ones before it left', async () => {
    const { customerId, code } = await newCustomer()
    const deposit = { transferId: randomUUID(), customerId, amount: 9_000n }
    const journals = [
      depositInitiated(deposit),
      depositSettled(deposit),
      lock(customerId, 9_000n),
    ]

    const results = await withTx(t.db, (tx) => post(tx, ...journals))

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
    const [first, second] = [lock(customerId, 4_000n), lock(customerId, 5_000n)]
    const tooMuch = lock(customerId, 1_001n)
    const journalsBefore = await count(ledgerJournals)

    await withTx(t.db, async (tx) => {
      await expect(post(tx, first, second, tooMuch)).rejects.toMatchObject({
        name: 'InsufficientFundsError',
        account: code,
        bucket: 'available',
        // What the two before it left
        balance: 1_000n,
        needed: 1_001n,
      })
      await post(tx, second)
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

    await expect(
      withTx(t.db, (tx) =>
        post(
          tx,
          lock(customerId, 2_000n),
          withdrawalLocked({ ...input, amount: 1_001n })
        )
      )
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
          lock(customerId, 9_000n),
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
      post(tx, initiated, settled, settled)
    )

    expect(again.map((result) => result.replayed)).toEqual([true, false, true])
    expect(again[0].journal).toEqual(first.journal)
    expect(await snapshot(code)).toEqual({ 'USD|available': 9_000n })
  })

  it('posts nothing for none', async () => {
    const journalsBefore = await count(ledgerJournals)
    expect(await withTx(t.db, (tx) => post(tx))).toEqual([])
    expect(await count(ledgerJournals)).toBe(journalsBefore)
  })

  it('takes more entries than one statement has parameters for', async () => {
    const { customerId, code } = await newCustomer()
    // Two entries each and six parameters an entry: past 65,535
    const deposits = Array.from({ length: 5_500 }, () =>
      depositInitiated({ transferId: randomUUID(), customerId, amount: 1n })
    )
    await withTx(t.db, (tx) => post(tx, ...deposits))
    expect(await snapshot(code)).toEqual({ 'USD|pending': 5_500n })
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
})

describe('revert', () => {
  it('restores every balance exactly and links to the original', async () => {
    const { customerId, code } = await newCustomer(80_000n)
    const input = { conversionId: randomUUID(), customerId, usdAmount: 30_000n }
    const steps = [mintLocked, mintReserved, mintSubmitted]
    const platformBefore = await Promise.all(
      Object.values(PLATFORM_ACCOUNTS).map((account) => snapshot(account.code))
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
    expect(reverted.map((result) => result.journal.reversesJournalId)).toEqual(
      [...posted].reverse().map((result) => result.journal.id)
    )
    expect(reverted[0].journal.kind).toBe('conversion.mint.submitted.reverted')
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

    const again = postOne(reverseJournal(original, { kind: 'manual.fix' }))
    await expect(again).rejects.toMatchObject({ reason: 'ALREADY_REVERSED' })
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
      lost.every((outcome) => outcome.reason instanceof InsufficientFundsError)
    ).toBe(true)
    expect(await snapshot(code)).toEqual({ 'USD|locked': 10_000n })
  })

  it('does not deadlock when journals touch the same rows in opposite order', async () => {
    const a = await newCustomer(100_000n)
    const b = await newCustomer(100_000n)
    const move = (from: string, to: string) =>
      buildJournal({
        kind: 'test.move',
        reference: randomUUID(),
        entries: [
          debit(from, 'USD', 'available', 10n),
          credit(to, 'USD', 'available', 10n),
        ],
      })

    const outcomes = await Promise.allSettled(
      Array.from({ length: 40 }, (_, index) =>
        postOne(index % 2 === 0 ? move(a.code, b.code) : move(b.code, a.code))
      )
    )

    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toEqual(
      []
    )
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
      const funding = { transferId: 'model', customerId, amount: 1_000_000n }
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
      await withTx(t.db, (tx) => post(tx, ...begun))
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
      posts.map((journals) => withTx(t.db, (tx) => post(tx, ...journals)))
    )

    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toEqual(
      []
    )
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

describe('the database on its own', () => {
  // These tests write with plain SQL, as a script or a bug would.

  it('rejects a negative customer balance', async () => {
    const { code } = await newCustomer(10_000n)
    const id = await accountId(code)

    const update = await pgError(
      t.db
        .update(ledgerBalances)
        .set({ amount: -1n })
        .where(eq(ledgerBalances.accountId, id))
    )
    expect(update.code).toBe('23514')
    expect(update.constraint).toBe(
      'ledger_balances_customer_not_negative_check'
    )

    const insert = await pgError(
      t.db.insert(ledgerBalances).values({
        accountId: id,
        asset: 'ACUSD',
        bucket: 'available',
        accountKind: 'customer',
        allowNegative: false,
        amount: -1n,
      })
    )
    expect(insert.constraint).toBe(
      'ledger_balances_customer_not_negative_check'
    )
    expect(await snapshot(code)).toEqual({ 'USD|available': 10_000n })
  })

  it('rejects a balance row that lies about its account to dodge the rule', async () => {
    const { code } = await newCustomer()
    const id = await accountId(code)
    const lie = await pgError(
      t.db.insert(ledgerBalances).values({
        accountId: id,
        asset: 'USD',
        bucket: 'available',
        accountKind: 'platform',
        allowNegative: true,
        amount: -500n,
      })
    )
    expect(lie.code).toBe('23503')
    expect(lie.constraint).toBe('ledger_balances_account_rules_fk')
  })

  it('rejects a customer account that is allowed to go negative', async () => {
    const error = await pgError(
      t.db.insert(ledgerAccounts).values({
        code: customerAccountCode(randomUUID()),
        kind: 'customer',
        normalSide: 'credit',
        allowNegative: true,
        name: 'Customer',
      })
    )
    expect(error.constraint).toBe('ledger_accounts_customer_rules_check')
  })

  it('rejects a negative balance on a platform account that has a floor', async () => {
    const id = await accountId(bank.code)
    const error = await pgError(
      t.db
        .update(ledgerBalances)
        .set({ amount: -1n })
        .where(eq(ledgerBalances.accountId, id))
    )
    expect(error.constraint).toBe('ledger_balances_platform_floor_check')
  })

  /** Inserts a journal and raw entries in one transaction. */
  const rawJournal = (
    entries: (tx: Tx, journalId: string) => Promise<unknown>
  ) =>
    withTx(t.db, async (tx) => {
      const [journal] = await tx
        .insert(ledgerJournals)
        .values({
          kind: 'test.raw',
          reference: randomUUID(),
          uniqHash: randomUUID().replaceAll('-', '').repeat(2),
        })
        .returning()
      await entries(tx, journal.id)
    })

  it('rejects an unbalanced journal at commit', async () => {
    const { code } = await newCustomer()
    const customer = await accountId(code)
    const platform = await accountId(bank.code)
    const journalsBefore = await count(ledgerJournals)

    const error = await pgError(
      rawJournal((tx, journalId) =>
        tx.insert(ledgerEntries).values([
          {
            journalId,
            accountId: platform,
            asset: 'USD',
            bucket: 'available',
            direction: 'debit',
            amount: 100n,
          },
          {
            journalId,
            accountId: customer,
            asset: 'USD',
            bucket: 'available',
            direction: 'credit',
            amount: 99n,
          },
        ])
      )
    )

    expect(error.code).toBe('23514')
    expect(error.constraint).toBe('ledger_entries_balanced')
    expect(error.message).toMatch(/does not balance for USD/)
    expect(await count(ledgerJournals)).toBe(journalsBefore)
  })

  it('rejects a journal that balances overall but not per asset', async () => {
    const { code } = await newCustomer()
    const customer = await accountId(code)
    const platform = await accountId(bank.code)

    const error = await pgError(
      rawJournal((tx, journalId) =>
        tx.insert(ledgerEntries).values([
          {
            journalId,
            accountId: platform,
            asset: 'USD',
            bucket: 'available',
            direction: 'debit',
            amount: 100n,
          },
          {
            journalId,
            accountId: customer,
            asset: 'ACUSD',
            bucket: 'available',
            direction: 'credit',
            amount: 100n,
          },
        ])
      )
    )
    expect(error.constraint).toBe('ledger_entries_balanced')
  })

  it('rejects a journal with no entries', async () => {
    const error = await pgError(rawJournal(async () => {}))
    expect(error.constraint).toBe('ledger_journals_has_entries')
  })

  it('rejects a zero or negative entry amount', async () => {
    const platform = await accountId(bank.code)
    for (const amount of [0n, -5n]) {
      const error = await pgError(
        rawJournal((tx, journalId) =>
          tx.insert(ledgerEntries).values({
            journalId,
            accountId: platform,
            asset: 'USD',
            bucket: 'available',
            direction: 'debit',
            amount,
          })
        )
      )
      expect(error.constraint).toBe('ledger_entries_amount_check')
    }
  })

  it('rejects UPDATE and DELETE on entries and journals', async () => {
    const { customerId } = await newCustomer()
    const { journal } = await postOne(
      depositInitiated({
        transferId: randomUUID(),
        customerId,
        amount: 1_000n,
      })
    )

    const attempts = [
      t.db
        .update(ledgerEntries)
        .set({ amount: 1n })
        .where(eq(ledgerEntries.journalId, journal.id)),
      t.db.delete(ledgerEntries).where(eq(ledgerEntries.journalId, journal.id)),
      t.db
        .update(ledgerJournals)
        .set({ memo: 'edited' })
        .where(eq(ledgerJournals.id, journal.id)),
      t.db.delete(ledgerJournals).where(eq(ledgerJournals.id, journal.id)),
    ]
    for (const attempt of attempts) {
      const error = await pgError(attempt)
      expect(error.code).toBe('23001')
      expect(error.message).toMatch(/is append-only/)
    }

    const entries = await t.db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.journalId, journal.id))
    expect(entries.map((entry) => entry.amount)).toEqual([1_000n, 1_000n])
  })
})

describe('health', () => {
  it('reports a balance that was changed behind the ledger', async () => {
    const { code } = await newCustomer(10_000n)
    const id = await accountId(code)
    expect((await health(t.db)).ok).toBe(true)

    const available = and(
      eq(ledgerBalances.accountId, id),
      eq(ledgerBalances.bucket, 'available')
    )
    await t.db.update(ledgerBalances).set({ amount: 10_500n }).where(available)
    const broken = await health(t.db)

    expect(broken.ok).toBe(false)
    expect(broken.balanceMismatches).toEqual([
      {
        account: code,
        asset: 'USD',
        bucket: 'available',
        balance: 10_500n,
        entries: 10_000n,
      },
    ])
    // The entries themselves still balance
    expect(broken.assetImbalances).toEqual([])
    expect(broken.unbalancedJournals).toEqual([])

    await t.db.update(ledgerBalances).set({ amount: 10_000n }).where(available)
    expect((await health(t.db)).ok).toBe(true)
  })

  it('stays clean, and matches the model, after a random run of journals', async () => {
    // A database of its own, so the model starts from the same empty state
    const own = await createTestDb()
    try {
      const customers = [randomUUID(), randomUUID(), randomUUID()]
      for (const customerId of customers) {
        await openCustomerAccount(own.db, customerId)
      }

      const who = fc.constantFrom(...customers)
      const cents = fc.bigInt({ min: 1n, max: 200_000n })
      const id = fc.integer({ min: 0, max: 24 }).map((n) => uuidV5(`ref_${n}`))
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
        fc.sample(fc.array(journal, { minLength: length, maxLength: length }), {
          numRuns: 1,
          seed,
        })[0]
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

        // What the database does
        const actual = await withTx(own.db, (tx) => post(tx, ...journals)).then(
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

      // Every balance in the database equals the model's
      const rows = await own.db
        .select({
          code: ledgerAccounts.code,
          asset: ledgerBalances.asset,
          bucket: ledgerBalances.bucket,
          amount: ledgerBalances.amount,
        })
        .from(ledgerBalances)
        .innerJoin(
          ledgerAccounts,
          eq(ledgerAccounts.id, ledgerBalances.accountId)
        )
      const actualBalances = Object.fromEntries(
        rows
          .filter((row) => row.amount !== 0n)
          .map((row) => [`${row.code}|${row.asset}|${row.bucket}`, row.amount])
      )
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
