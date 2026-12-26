import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  buyFilled,
  buyLocked,
  buyReleased,
  depositInitiated,
  depositSettled,
  withdrawalLocked,
} from '~domain/ledger/templates'
import { withTx } from '~server/db/client'
import { ledgerPostingSchema } from '~server/http/contracts/shared'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { postJournals as post } from '~test/setup/test-ledger'

import { postingsFor } from './postings'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

const id = () => crypto.randomUUID()

describe('postingsFor', () => {
  it('reads the journals of a transfer, with each line in words', async () => {
    const customer = await createTestCustomer(t)
    const deposit = {
      transferId: id(),
      customerId: customer.id,
      amount: 12_550n,
    }
    await withTx(t.db, async (tx) => {
      await post(tx, depositInitiated(deposit))
    })
    await withTx(t.db, async (tx) => {
      await post(tx, depositSettled(deposit))
    })

    const postings = await postingsFor(t.db, [deposit.transferId])

    expect(postings.map((posting) => posting.kind)).toEqual([
      'deposit.initiated',
      'deposit.settled',
    ])
    expect(postings[0]).toMatchObject({
      reference: deposit.transferId,
      memo: null,
      reversesJournalId: null,
      entries: [
        {
          account: {
            code: 'plat:bank',
            name: 'Cash at the partner bank',
            kind: 'platform',
            customerId: null,
          },
          bucket: { code: 'pending', name: 'Pending' },
          asset: 'USD',
          amount: '125.50',
          side: 'debit',
        },
        {
          account: {
            code: `cust:${customer.id}`,
            name: 'Customer',
            kind: 'customer',
            customerId: customer.id,
          },
          bucket: { code: 'pending', name: 'Pending' },
          asset: 'USD',
          amount: '125.50',
          side: 'credit',
        },
      ],
    })
    expect(postings[1].entries).toHaveLength(4)
    // The shape a route sends, as the shared contract schema reads it
    expect(ledgerPostingSchema.array().parse(postings)).toEqual(postings)
    expect(new Date(postings[0].postedAt).toISOString()).toBe(
      postings[0].postedAt
    )
  })

  it('reads an order and its fills, in the order they were posted', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_000n)
    const orderId = id()
    const fills = [id(), id()]
    const order = { orderId, customerId: customer.id }
    await withTx(t.db, async (tx) => {
      await post(tx, buyLocked({ ...order, amount: 50_000n }))
      // Two journals in one transaction share a time and keep their order
      await post(
        tx,
        buyFilled({
          fillId: fills[0],
          customerId: customer.id,
          symbol: 'ACME',
          quantity: 1_500_000n,
          amount: 30_000n,
        })
      )
      await post(
        tx,
        buyFilled({
          fillId: fills[1],
          customerId: customer.id,
          symbol: 'ACME',
          quantity: 250_000n,
          amount: 0n,
        })
      )
      await post(tx, buyReleased({ ...order, amount: 20_000n }))
    })

    const postings = await postingsFor(t.db, [orderId, ...fills])

    expect(
      postings.map((posting) => [posting.kind, posting.reference])
    ).toEqual([
      ['trade.buy.locked', orderId],
      ['trade.buy.filled', fills[0]],
      ['trade.buy.filled', fills[1]],
      ['trade.buy.released', orderId],
    ])
    // Shares with the six decimals of their scale, dollars with two
    expect(
      postings[1].entries.map((entry) => [
        entry.account.code,
        entry.bucket.name,
        entry.asset,
        entry.amount,
        entry.side,
      ])
    ).toEqual([
      // Debits first, then credits, each by account code
      [`cust:${customer.id}`, 'Locked', 'USD', '300.00', 'debit'],
      ['plat:broker', 'Available', 'ACME', '1.500000', 'debit'],
      [`cust:${customer.id}`, 'Available', 'ACME', '1.500000', 'credit'],
      ['plat:clearing', 'Due', 'USD', '300.00', 'credit'],
    ])
    // A fill worth no cents moves its shares only
    expect(postings[2].entries.map((entry) => entry.asset)).toEqual([
      'ACME',
      'ACME',
    ])
    expect(postings[2].entries[0].amount).toBe('0.250000')
  })

  it('brings a revert with the journal it undoes', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 10_000n)
    const withdrawal = {
      transferId: id(),
      customerId: customer.id,
      asset: 'USD' as const,
      amount: 2_500n,
    }
    const [locked] = await withTx(t.db, (tx) =>
      post(tx, withdrawalLocked(withdrawal))
    )
    await withTx(t.db, async (tx) => {
      await post(tx, withdrawalLocked.revert(withdrawal))
    })

    const postings = await postingsFor(t.db, [withdrawal.transferId])

    expect(postings.map((posting) => posting.kind)).toEqual([
      'withdrawal.locked',
      'withdrawal.locked.reverted',
    ])
    expect(postings[1].reversesJournalId).toBe(postings[0].id)
    expect(postings[0].id).toBe(locked.journal.id)
    // The same lines, sides swapped
    expect(
      postings.map((posting) =>
        posting.entries.map((entry) => `${entry.side} ${entry.bucket.code}`)
      )
    ).toEqual([
      ['debit available', 'credit locked'],
      ['debit locked', 'credit available'],
    ])
  })

  it('leaves out journals of other references, and reads each one once', async () => {
    const customer = await createTestCustomer(t)
    const mine = { transferId: id(), customerId: customer.id, amount: 100n }
    const other = { transferId: id(), customerId: customer.id, amount: 200n }
    await withTx(t.db, async (tx) => {
      await post(tx, depositInitiated(mine))
      await post(tx, depositInitiated(other))
    })

    const postings = await postingsFor(t.db, [
      mine.transferId,
      mine.transferId,
      'no-such-reference',
    ])

    expect(postings).toHaveLength(1)
    expect(postings[0].reference).toBe(mine.transferId)
    expect(postings[0].entries[0].amount).toBe('1.00')
  })

  it('reads nothing for no references', async () => {
    expect(await postingsFor(t.db, [])).toEqual([])
  })

  it('reads any number of references, in the order they were posted', async () => {
    // More than one query takes: an order with many fills, say
    const customer = await createTestCustomer(t)
    const deposits = Array.from({ length: 450 }, (_, index) => ({
      transferId: id(),
      customerId: customer.id,
      amount: BigInt(index + 1),
    }))
    await withTx(t.db, async (tx) => {
      for (const deposit of deposits) await post(tx, depositInitiated(deposit))
    })

    // Asked in another order, with one that has no journal
    const asked = [
      ...deposits.map((deposit) => deposit.transferId).reverse(),
      'no-such-reference',
    ]
    const postings = await postingsFor(t.db, asked)

    expect(postings.map((posting) => posting.reference)).toEqual(
      deposits.map((deposit) => deposit.transferId)
    )
    expect(postings.at(-1)?.entries[0].amount).toBe('4.50')
  })

  it('writes every amount as a decimal string, never a number', async () => {
    const customer = await createTestCustomer(t)
    const deposit = { transferId: id(), customerId: customer.id, amount: 7n }
    await withTx(t.db, (tx) => post(tx, depositInitiated(deposit)))

    const [posting] = await postingsFor(t.db, [deposit.transferId])
    for (const entry of posting.entries) {
      expect(typeof entry.amount).toBe('string')
      expect(entry.amount).toBe('0.07')
    }
  })
})
