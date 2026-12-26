import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { PROVIDER_KINDS } from '~domain/providers/kinds'
import { createDb, createPool, withTx } from '~server/db/client'
import { mockProviderRecords } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { createMockBroker } from '~server/providers/broker/mock'
import { createMockIssuer } from '~server/providers/issuer/mock'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { mockStore, MockStoreError } from './store'

// What a mock bank would keep about a transfer it accepted
interface MockTransfer {
  amount: string
  status: 'accepted' | 'settled' | 'returned'
  submittedAt: string
  note?: string
}

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

afterEach(() => setRouteRuntime(undefined))

/** A store on the test database, as a mock adapter would make one. */
const railsStore = () => mockStore<MockTransfer>('rails', { db: () => t.db })

let counter = 0
const unique = (prefix: string) => {
  counter += 1
  return `${prefix}_${counter}_${Date.now()}`
}

const accepted = (amount = '120.50'): MockTransfer => ({
  amount,
  status: 'accepted',
  submittedAt: '2026-03-01T10:00:00.000Z',
})

const rowsWithKey = (key: string) =>
  t.db
    .select()
    .from(mockProviderRecords)
    .where(eq(mockProviderRecords.idempotencyKey, key))

describe('mockStore', () => {
  it('keeps a record and gives it back by its reference', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')

    const created = await store.create({ reference, data: accepted() })

    expect(created).toMatchObject({
      kind: 'rails',
      reference,
      idempotencyKey: null,
      data: accepted(),
      replayed: false,
    })
    expect(created.createdAt).toBeInstanceOf(Date)
    expect(await store.get(reference)).toEqual({
      kind: 'rails',
      reference,
      idempotencyKey: null,
      data: accepted(),
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    })
  })

  it('gives null for a reference it does not have', async () => {
    expect(await railsStore().get('mock_tr_nothing')).toBeNull()
  })

  it('finds a record by the key of its call, and makes none by looking', async () => {
    const store = railsStore()
    const key = unique('evt')
    expect(await store.find(key)).toBeNull()
    expect(await rowsWithKey(key)).toEqual([])

    const made = await store.create({
      reference: unique('mock_tr'),
      idempotencyKey: key,
      data: accepted(),
    })
    expect(await store.find(key)).toMatchObject({
      reference: made.reference,
      idempotencyKey: key,
      data: accepted(),
    })
    // Another kind of provider has its own keys
    const custody = mockStore<MockTransfer>('custody', { db: () => t.db })
    expect(await custody.find(key)).toBeNull()
  })

  it('answers a second create under one idempotency key with the first record', async () => {
    const store = railsStore()
    const key = unique('evt')
    const first = await store.create({
      reference: unique('mock_tr'),
      idempotencyKey: key,
      data: accepted('120.50'),
    })

    // The retry of the same call: a new reference, and even other data
    const again = await store.create({
      reference: unique('mock_tr'),
      idempotencyKey: key,
      data: accepted('999.99'),
    })

    expect(again).toEqual({ ...first, replayed: true })
    expect(again.reference).toBe(first.reference)
    expect(again.data.amount).toBe('120.50')
    expect(await rowsWithKey(key)).toHaveLength(1)
  })

  it('gives the replay the record as it is now, not as it was made', async () => {
    const store = railsStore()
    const key = unique('evt')
    const first = await store.create({
      reference: unique('mock_tr'),
      idempotencyKey: key,
      data: accepted(),
    })
    await store.update(first.reference, { status: 'settled' })

    const again = await store.create({
      reference: unique('mock_tr'),
      idempotencyKey: key,
      data: accepted(),
    })
    expect(again.replayed).toBe(true)
    expect(again.data.status).toBe('settled')
  })

  it('makes one record of many creates with one key at the same moment', async () => {
    const store = railsStore()
    const key = unique('evt')

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        store.create({
          reference: unique('mock_tr'),
          idempotencyKey: key,
          data: accepted(),
        })
      )
    )

    expect(await rowsWithKey(key)).toHaveLength(1)
    expect(new Set(results.map((record) => record.reference)).size).toBe(1)
    expect(results.filter((record) => !record.replayed)).toHaveLength(1)
  })

  it('keeps every create that sends no key', async () => {
    const store = railsStore()
    const first = await store.create({
      reference: unique('mock_tr'),
      data: accepted(),
    })
    const second = await store.create({
      reference: unique('mock_tr'),
      data: accepted(),
    })
    expect(second.replayed).toBe(false)
    expect(second.reference).not.toBe(first.reference)
  })

  it('refuses a reference that is taken, with or without another key', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    await store.create({
      reference,
      idempotencyKey: unique('evt'),
      data: accepted(),
    })

    for (const idempotencyKey of [undefined, unique('evt')]) {
      const attempt = store.create({
        reference,
        idempotencyKey,
        data: accepted(),
      })
      await expect(attempt).rejects.toBeInstanceOf(MockStoreError)
      await expect(attempt).rejects.toThrow(
        `rails: there is already a record with the reference ${reference}`
      )
    }
  })

  it('keeps the kinds apart: one reference and one key can be used by two', async () => {
    const rails = railsStore()
    const custody = mockStore<MockTransfer>('custody', { db: () => t.db })
    const reference = unique('mock_shared')
    const key = unique('evt')

    const first = await rails.create({
      reference,
      idempotencyKey: key,
      data: accepted('1.00'),
    })
    const second = await custody.create({
      reference,
      idempotencyKey: key,
      data: accepted('2.00'),
    })

    expect(second.replayed).toBe(false)
    expect((await rails.get(reference))?.data.amount).toBe('1.00')
    expect((await custody.get(reference))?.data.amount).toBe('2.00')
    expect(first.kind).toBe('rails')
    expect(second.kind).toBe('custody')
  })

  it('changes the fields of an update and leaves the others', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    const created = await store.create({ reference, data: accepted() })
    await new Promise((resolve) => setTimeout(resolve, 15))

    const updated = await store.update(reference, {
      status: 'returned',
      note: 'The bank sent it back',
    })

    expect(updated.data).toEqual({
      ...accepted(),
      status: 'returned',
      note: 'The bank sent it back',
    })
    expect(updated.createdAt).toEqual(created.createdAt)
    expect(updated.updatedAt.getTime()).toBeGreaterThan(
      created.updatedAt.getTime()
    )
    expect(await store.get(reference)).toEqual(updated)
  })

  it('lands two updates of different fields that arrive together', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    await store.create({ reference, data: accepted() })

    await Promise.all([
      store.update(reference, { status: 'settled' }),
      store.update(reference, { note: 'checked by hand' }),
    ])

    expect((await store.get(reference))?.data).toMatchObject({
      status: 'settled',
      note: 'checked by hand',
    })
  })

  it('changes a record only while it is as expected, and says when it was not', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    await store.create({ reference, data: accepted() })

    const settled = await store.updateIf(
      reference,
      { status: 'accepted' },
      { status: 'settled' }
    )
    expect(settled?.data).toEqual({ ...accepted(), status: 'settled' })

    // No longer accepted: nothing changes
    expect(
      await store.updateIf(
        reference,
        { status: 'accepted' },
        { status: 'returned' }
      )
    ).toBeNull()
    expect((await store.get(reference))?.data.status).toBe('settled')

    // Every field given has to match, and a field that is not there
    // counts as null
    expect(
      await store.updateIf(
        reference,
        { status: 'settled', amount: '1.00' },
        { note: 'x' }
      )
    ).toBeNull()
    expect(
      await store.updateIf(
        reference,
        { status: 'settled', note: null as unknown as string },
        { note: 'first note' }
      )
    ).not.toBeNull()
  })

  it('lets exactly one of two picks at the same moment stand, every time', async () => {
    const store = mockStore<{ status: string; pick?: string }>('kyc', {
      db: () => t.db,
    })
    for (let round = 0; round < 10; round += 1) {
      const reference = unique('mock_check')
      await store.create({ reference, data: { status: 'open' } })

      const picks = await Promise.all(
        ['first', 'second'].map((pick) =>
          store.updateIf(
            reference,
            { status: 'open' },
            { status: 'picked', pick }
          )
        )
      )

      const winners = picks.filter((record) => record !== null)
      expect(winners).toHaveLength(1)
      expect((await store.get(reference))?.data).toEqual({
        status: 'picked',
        pick: winners[0]!.data.pick,
      })
    }
  })

  it('refuses a conditional update of a record it does not have, or with nothing to check', async () => {
    const store = railsStore()
    await expect(
      store.updateIf('mock_tr_nothing', { status: 'accepted' }, { note: 'x' })
    ).rejects.toThrow(MockStoreError)

    const reference = unique('mock_tr')
    await store.create({ reference, data: accepted() })
    await expect(store.updateIf(reference, {}, { note: 'x' })).rejects.toThrow(
      /needs at least one field to check/
    )
    await expect(
      store.updateIf(reference, { status: 'accepted' }, { amount: 1n as never })
    ).rejects.toThrow('patch.amount is not plain JSON')
    expect((await store.get(reference))?.data).toEqual(accepted())
  })

  it('refuses to update a record it does not have', async () => {
    await expect(
      railsStore().update('mock_tr_nothing', { status: 'settled' })
    ).rejects.toThrow('rails: there is no record with the reference')
  })

  it('refuses a record without a reference, and an empty key', async () => {
    const store = railsStore()
    await expect(
      store.create({ reference: '', data: accepted() })
    ).rejects.toBeInstanceOf(MockStoreError)
    await expect(
      store.create({
        reference: unique('mock_tr'),
        idempotencyKey: '',
        data: accepted(),
      })
    ).rejects.toBeInstanceOf(MockStoreError)
  })

  it.each<[string, object, string]>([
    ['a bigint amount', { amount: 120_50n }, 'data.amount'],
    ['a Date', { submittedAt: new Date() }, 'data.submittedAt'],
    ['a number that is not one', { rate: Number.NaN }, 'data.rate'],
    ['something nested', { legs: [{ amount: 1n }] }, 'data.legs[0].amount'],
    ['a gap in a list', { legs: ['a', undefined] }, 'data.legs[1]'],
    ['a class instance', { when: new Map() }, 'data.when'],
  ])('refuses %s, and names where it is', async (_, data, path) => {
    const store = mockStore<object>('rails', { db: () => t.db })
    const attempt = store.create({ reference: unique('mock_tr'), data })
    await expect(attempt).rejects.toBeInstanceOf(MockStoreError)
    await expect(attempt).rejects.toThrow(`${path} is not plain JSON`)
  })

  it.each<[string, object, string]>([
    ['a NUL character in a text', { note: 'bad\u0000input' }, 'data.note'],
    ['half of a surrogate pair', { note: 'cut \ud83d' }, 'data.note'],
    ['a NUL character in a key', { 'odd\u0000key': 'x' }, 'data'],
    ['half of a surrogate pair in a key', { '\ude00': 'x' }, 'data'],
    [
      'one deep in a list',
      { legs: [{ memo: 'a\u0000' }] },
      'data.legs[0].memo',
    ],
  ])(
    'refuses %s with its own error, not one from the database',
    async (_, data, path) => {
      const store = mockStore<object>('rails', { db: () => t.db })
      const attempt = store.create({ reference: unique('mock_tr'), data })
      await expect(attempt).rejects.toBeInstanceOf(MockStoreError)
      await expect(attempt).rejects.toThrow(path)
      await expect(attempt).rejects.toThrow(/NUL character|not well formed/)
    }
  )

  it('refuses such text in a patch, a reference or a key, and stores nothing', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    await store.create({ reference, data: accepted() })

    await expect(
      store.update(reference, { note: 'bad\u0000input' })
    ).rejects.toBeInstanceOf(MockStoreError)
    await expect(
      store.create({ reference: 'mock\u0000tr', data: accepted() })
    ).rejects.toBeInstanceOf(MockStoreError)
    await expect(
      store.create({
        reference: unique('mock_tr'),
        idempotencyKey: 'key \ud83d',
        data: accepted(),
      })
    ).rejects.toBeInstanceOf(MockStoreError)
    expect((await store.get(reference))?.data).toEqual(accepted())

    // Nothing can be stored under such a reference, so nothing is found
    expect(await store.get('mock\u0000tr')).toBeNull()
    await expect(
      store.update('mock\u0000tr', { status: 'settled' })
    ).rejects.toBeInstanceOf(MockStoreError)
  })

  it('leaves out a field that is undefined, in a record and in a patch', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    const created = await store.create({
      reference,
      data: { ...accepted(), note: undefined },
    })
    expect(created.data).toEqual(accepted())

    // An optional field that was not given changes nothing
    const updated = await store.update(reference, {
      status: 'settled',
      note: undefined,
    })
    expect(updated.data).toEqual({ ...accepted(), status: 'settled' })
  })

  it('refuses a patch that is not plain JSON, and leaves the record as it was', async () => {
    const store = mockStore<{ amount: unknown }>('rails', { db: () => t.db })
    const reference = unique('mock_tr')
    await store.create({ reference, data: { amount: '1.00' } })
    await expect(store.update(reference, { amount: 100n })).rejects.toThrow(
      'patch.amount is not plain JSON'
    )
    expect((await store.get(reference))?.data).toEqual({ amount: '1.00' })
  })
})

describe('a mock call and the transaction around it', () => {
  it('stays when the transaction of its caller rolls back, as a call to a vendor would', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    const key = unique('evt')

    // An outbox handler: it calls the provider, then fails
    await expect(
      withTx(t.db, async () => {
        await store.create({
          reference,
          idempotencyKey: key,
          data: accepted(),
        })
        throw new Error('the handler failed after the call')
      })
    ).rejects.toThrow('the handler failed after the call')

    // The vendor took the call all the same
    expect(await store.get(reference)).not.toBeNull()

    // The retry sends the same key, and gets what was made the first time
    const retry = await withTx(t.db, () =>
      store.create({
        reference: unique('mock_tr'),
        idempotencyKey: key,
        data: accepted(),
      })
    )
    expect(retry).toMatchObject({ reference, replayed: true })
    expect(await rowsWithKey(key)).toHaveLength(1)
  })

  it('keeps an update made inside a transaction that rolls back', async () => {
    const store = railsStore()
    const reference = unique('mock_tr')
    await store.create({ reference, data: accepted() })

    await expect(
      withTx(t.db, async () => {
        await store.update(reference, { status: 'settled' })
        throw new Error('rolled back')
      })
    ).rejects.toThrow('rolled back')

    expect((await store.get(reference))?.data.status).toBe('settled')
  })
})

describe('the database a store uses', () => {
  it('is the one the app runs on, unless it is given another', async () => {
    // What a route test sets, and what the app has outside a test
    setRouteRuntime({ databaseConfigured: true, db: t.db })
    const store = mockStore<MockTransfer>('rails')
    const reference = unique('mock_tr')

    await store.create({ reference, data: accepted() })

    const [row] = await t.db
      .select()
      .from(mockProviderRecords)
      .where(eq(mockProviderRecords.reference, reference))
    expect(row).toMatchObject({ kind: 'rails', data: accepted() })
  })

  it('is the one set for the mock providers, when the runtime sets one', async () => {
    const pool = createPool(t.url, { max: 1 })
    try {
      setRouteRuntime({
        databaseConfigured: true,
        // Not reachable: the store must not use it
        db: undefined as never,
        mockProviderDb: createDb(pool),
      })
      const reference = unique('mock_tr')
      await mockStore<MockTransfer>('rails').create({
        reference,
        data: accepted(),
      })
      const [row] = await t.db
        .select()
        .from(mockProviderRecords)
        .where(eq(mockProviderRecords.reference, reference))
      expect(row).toMatchObject({ kind: 'rails' })
    } finally {
      await pool.end()
    }
  })

  it('is asked for on every call, so a store made at load follows a test that sets it later', async () => {
    const store = mockStore<MockTransfer>('rails')
    setRouteRuntime({ databaseConfigured: true, db: t.db })
    const reference = unique('mock_tr')
    await store.create({ reference, data: accepted() })
    expect(await store.get(reference)).not.toBeNull()
  })
})

describe('mock_provider_records in the database', () => {
  it('takes every kind of provider, and no other', async () => {
    for (const kind of PROVIDER_KINDS) {
      const store = mockStore<{ ok: boolean }>(kind, { db: () => t.db })
      await store.create({ reference: unique('mock_kind'), data: { ok: true } })
    }
    const error = await pgError(
      t.db.execute(
        sql`INSERT INTO mock_provider_records (kind, reference) VALUES ('fax', 'mock_1')`
      )
    )
    expect(error.constraint).toBe('mock_provider_records_kind_check')
  })

  it('refuses a second record for one kind and key, whatever the code does', async () => {
    const key = unique('evt')
    await t.db.insert(mockProviderRecords).values({
      kind: 'rails',
      reference: unique('mock_tr'),
      idempotencyKey: key,
    })
    const error = await pgError(
      t.db.insert(mockProviderRecords).values({
        kind: 'rails',
        reference: unique('mock_tr'),
        idempotencyKey: key,
      })
    )
    expect(error.code).toBe('23505')
    expect(error.constraint).toBe('mock_provider_records_idempotency_key')
  })
})

describe('asking whether a call arrived', () => {
  const now = new Date('2026-03-01T10:00:00.000Z')
  const store = { db: () => t.db }

  it('has the broker name the order of a key, and place none', async () => {
    const broker = createMockBroker({ store, delaySeconds: () => 20 })
    const key = unique('order-submit')
    expect(await broker.findOrder(key, now)).toBeNull()
    const { ref } = await broker.placeOrder({
      key,
      orderId: crypto.randomUUID(),
      symbol: 'NOVA',
      side: 'buy',
      type: 'limit',
      quantity: 1_000_000n,
      worstPrice: 1n,
      expiresAt: new Date(now.getTime() + 86_400_000),
      now,
    })
    expect(await broker.findOrder(key, now)).toEqual(
      await broker.getOrder(ref, now)
    )
  })

  it('has the issuer name the request of a key, and make none', async () => {
    const issuer = createMockIssuer({ store, delaySeconds: () => 20 })
    const key = unique('mint')
    expect(await issuer.find(key, now)).toBeNull()
    const { ref } = await issuer.mint({
      key,
      conversionId: crypto.randomUUID(),
      usdAmount: 40_00n,
      now,
    })
    expect(await issuer.find(key, now)).toEqual({
      ref,
      status: 'pending',
      reason: null,
    })
    const later = new Date(now.getTime() + 21_000)
    expect(await issuer.find(key, later)).toEqual(
      await issuer.status(ref, later)
    )
  })
})
