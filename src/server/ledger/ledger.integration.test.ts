import { and, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { customerAccountCode, PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import { depositInitiated, withdrawalLocked } from '~domain/ledger/templates'
import { withTx, type Tx } from '~server/db/client'
import {
  ledgerAccounts,
  ledgerBalances,
  ledgerEntries,
  ledgerJournals,
} from '~server/db/schema'
import { describeLedgerStore } from '~test/contracts/ledger-store'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { ledgerActions } from '~test/setup/test-ledger'

import { openCustomerAccount } from './accounts'
import { health } from './health'
import { post } from './post'

// The contract of a ledger store, kept by the one in Postgres, and then
// what is about Postgres itself

vi.stubEnv('LEDGER_STORE', 'postgres')

describeLedgerStore('Postgres', { createDb: createTestDb })

const { bank, clearing } = PLATFORM_ACCOUNTS

let t: TestDb
const { postOne, newCustomer, snapshot, count } = ledgerActions(() => t)

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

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

describe('post, in Postgres', () => {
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
})
