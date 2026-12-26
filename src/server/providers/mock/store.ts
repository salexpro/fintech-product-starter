import 'server-only'

import { and, asc, eq, sql } from 'drizzle-orm'

import type { ProviderKind } from '~domain/providers/kinds'
import type { Json } from '~domain/shared/json'
import type { Db } from '~server/db/client'
import { mockProviderRecords } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

/** One thing a mock provider was handed and remembers. */
export interface MockRecord<Data extends object> {
  kind: ProviderKind
  /** The mock's own id for the thing, as a vendor's would be. */
  reference: string
  /** The key the call that made it was sent with, if any. */
  idempotencyKey: string | null
  data: Data
  createdAt: Date
  updatedAt: Date
}

export interface MockStore<Data extends object> {
  readonly kind: ProviderKind
  /**
   * Keeps a new record. When `idempotencyKey` was seen before for this
   * kind, nothing is stored: the first record is returned as it is
   * now, with `replayed: true`. That is how a vendor answers a call it
   * has already taken.
   */
  create(input: {
    reference: string
    idempotencyKey?: string
    data: Data
  }): Promise<MockRecord<Data> & { replayed: boolean }>
  /** The record with this reference, or null. */
  get(reference: string): Promise<MockRecord<Data> | null>
  /** The record that a call with this idempotency key made, or null. */
  find(idempotencyKey: string): Promise<MockRecord<Data> | null>
  /** Every record of the kind, by reference. */
  list(): Promise<MockRecord<Data>[]>
  /**
   * Changes some fields of a record's data and leaves the others. The
   * merge is one level deep: a field that holds an object is replaced
   * whole.
   */
  update(reference: string, patch: Partial<Data>): Promise<MockRecord<Data>>
  /**
   * Changes some fields of a record's data, as `update` does, but only
   * while every field in `expected` still has the value given there. A
   * field the data does not have counts as null. Answers the changed
   * record, or null when the record was not as expected, and throws
   * MockStoreError when there is no such record.
   *
   * It is one statement, so it is a check and a change together. Of two
   * calls at the same moment, the second waits for the first, then
   * checks against what the first wrote. That is how a mock keeps
   * "only if it is still open" or "the first pick stands":
   *
   *   const picked = await checks.updateIf(
   *     reference,
   *     { status: 'open' },
   *     { status: 'picked', pick }
   *   )
   *   if (!picked) return 'already decided'
   *
   * Each field of `expected` is compared whole, so give the fields that
   * decide, such as a status, not a list or an object to match part of.
   */
  updateIf(
    reference: string,
    expected: Partial<Data>,
    patch: Partial<Data>
  ): Promise<MockRecord<Data> | null>
}

export interface MockStoreOptions {
  /**
   * The database to keep the records in. Defaults to the mock
   * providers' own pool, apart from the app's (getMockProviderDb). A
   * test that set its database with setRouteRuntime gets that one,
   * unless it also set `mockProviderDb`.
   */
  db?: () => Db
}

/** A mock asked its store for something that cannot be done. */
export class MockStoreError extends Error {
  override name = 'MockStoreError'
}

type Row = typeof mockProviderRecords.$inferSelect

/**
 * Refuses a text Postgres cannot store: one with a NUL character, or
 * one that is not well formed, as a text cut through the middle of an
 * emoji is. Postgres answers either with an error of its own, in jsonb
 * and in a text column alike.
 */
function assertStorableText(text: string, what: string): void {
  if (text.includes('\u0000')) {
    throw new MockStoreError(`${what} holds a NUL character`)
  }
  if (!text.isWellFormed()) {
    throw new MockStoreError(
      `${what} is not well formed: it holds half of a surrogate pair`
    )
  }
}

/** What goes in a jsonb column and comes back the same. */
function assertPlainJson(value: unknown, path: string): void {
  if (value === null) return
  switch (typeof value) {
    case 'string':
      assertStorableText(value, path)
      return
    case 'boolean':
      return
    case 'number':
      if (Number.isFinite(value)) return
      break
    case 'object':
      if (Array.isArray(value)) {
        value.forEach((item, index) =>
          assertPlainJson(item, `${path}[${index}]`)
        )
        return
      }
      if (Object.getPrototypeOf(value) === Object.prototype) {
        for (const [key, item] of Object.entries(value)) {
          // Left out by JSON, as an optional field that was not given
          if (item === undefined) continue
          assertStorableText(key, `A key in ${path}`)
          assertPlainJson(item, `${path}.${key}`)
        }
        return
      }
      break
  }
  throw new MockStoreError(
    `${path} is not plain JSON. Keep an amount as a decimal string and a time as an ISO string.`
  )
}

/**
 * Where a mock provider keeps what it was handed: the transfer it
 * accepted, the check it started. A real vendor keeps that on its own
 * side. A mock has no side of its own, so it keeps it in one shared
 * table, `mock_provider_records`, through this store.
 *
 *   const transfers = mockStore<MockTransfer>('rails')
 *   const record = await transfers.create({
 *     reference: `mock_tr_${crypto.randomUUID()}`,
 *     idempotencyKey: input.key,
 *     data: { amount: '120.50', submittedAt: now.toISOString() },
 *   })
 *
 * **It does not use the caller's transaction, on purpose.** A call to a
 * vendor is a side effect outside the database. When the transaction
 * around it rolls back, the vendor has still taken the call, and the
 * next attempt arrives as a repeat. The mocks behave the same way:
 * every write here commits at once. An outbox handler that fails after
 * its mock call leaves the mock's record behind, and the retry gets it
 * back under the same idempotency key. That is the path a real adapter
 * has to survive, and the mocks exercise it on every run.
 *
 * Two things follow:
 *
 * - A mock call made inside a transaction needs a second connection
 *   while the first is held. It takes it from a small pool of its own,
 *   not from the app's, so a mock never waits behind the transactions
 *   that wait for it, however many runs overlap.
 * - In a test, the store reaches the database the route runtime points
 *   at: its `mockProviderDb` when it sets one, else its `db`. Set it
 *   with setRouteRuntime, or pass `db`.
 *
 * `data` is plain JSON: an amount as a decimal string, a time as an ISO
 * string. Anything else is refused, because it would not come back as
 * it went in. So is a text Postgres cannot store, with a NUL character
 * or half of a surrogate pair, in the data, a key, the reference or the
 * idempotency key: the caller gets a MockStoreError, not a database
 * error.
 */
export function mockStore<Data extends object>(
  kind: ProviderKind,
  options: MockStoreOptions = {}
): MockStore<Data> {
  const db = options.db ?? (() => getRouteRuntime().mockProviderDb)
  const table = mockProviderRecords

  const toRecord = (row: Row): MockRecord<Data> => ({
    kind: row.kind,
    reference: row.reference,
    idempotencyKey: row.idempotencyKey,
    data: row.data as Data,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })

  const byReference = (reference: string) =>
    and(eq(table.kind, kind), eq(table.reference, reference))

  const find = async (key: string): Promise<MockRecord<Data> | null> => {
    const [row] = await db()
      .select()
      .from(table)
      .where(and(eq(table.kind, kind), eq(table.idempotencyKey, key)))
    return row ? toRecord(row) : null
  }

  return {
    kind,

    async create({ reference, idempotencyKey, data }) {
      if (!reference) {
        throw new MockStoreError(`${kind}: a record needs a reference`)
      }
      if (idempotencyKey === '') {
        throw new MockStoreError(
          `${kind}: an idempotency key is not empty. Leave it out instead.`
        )
      }
      assertStorableText(reference, `${kind}: the reference`)
      if (idempotencyKey !== undefined) {
        assertStorableText(idempotencyKey, `${kind}: the idempotency key`)
      }
      assertPlainJson(data, 'data')

      // One statement. Of two calls with one key at the same moment,
      // the second waits on the unique index and then inserts nothing.
      const [inserted] = await db()
        .insert(table)
        .values({
          kind,
          reference,
          idempotencyKey: idempotencyKey ?? null,
          data: data as { [key: string]: Json },
        })
        .onConflictDoNothing()
        .returning()
      if (inserted) return { ...toRecord(inserted), replayed: false }

      if (idempotencyKey !== undefined) {
        const first = await find(idempotencyKey)
        if (first) return { ...first, replayed: true }
      }
      // Not the key, so it was the reference
      throw new MockStoreError(
        `${kind}: there is already a record with the reference ${reference}`
      )
    },

    async get(reference) {
      // Nothing can be stored under a reference Postgres cannot hold
      if (reference.includes('\u0000') || !reference.isWellFormed()) {
        return null
      }
      const [row] = await db()
        .select()
        .from(table)
        .where(byReference(reference))
      return row ? toRecord(row) : null
    },

    find,

    async list() {
      const rows = await db()
        .select()
        .from(table)
        .where(eq(table.kind, kind))
        .orderBy(asc(table.reference))
      return rows.map(toRecord)
    },

    async updateIf(reference, expected, patch) {
      assertStorableText(reference, `${kind}: the reference`)
      assertPlainJson(expected, 'expected')
      assertPlainJson(patch, 'patch')
      const fields = Object.entries(expected).filter(
        ([, value]) => value !== undefined
      )
      if (fields.length === 0) {
        throw new MockStoreError(
          `${kind}: updateIf needs at least one field to check. Use update to change a record whatever it holds.`
        )
      }
      // Compared in the statement, under the row lock the update takes
      const matches = fields.map(
        ([field, value]) =>
          sql`coalesce(${table.data} -> ${field}::text, 'null'::jsonb) = ${JSON.stringify(value)}::jsonb`
      )
      const [row] = await db()
        .update(table)
        .set({
          data: sql`${table.data} || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: sql`now()`,
        })
        .where(and(byReference(reference), ...matches))
        .returning()
      if (row) return toRecord(row)

      const [existing] = await db()
        .select({ reference: table.reference })
        .from(table)
        .where(byReference(reference))
      if (!existing) {
        throw new MockStoreError(
          `${kind}: there is no record with the reference ${reference}`
        )
      }
      return null
    },

    async update(reference, patch) {
      assertStorableText(reference, `${kind}: the reference`)
      assertPlainJson(patch, 'patch')
      // Merged in the statement, so two updates of different fields at
      // the same moment both land
      const [row] = await db()
        .update(table)
        .set({
          data: sql`${table.data} || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: sql`now()`,
        })
        .where(byReference(reference))
        .returning()
      if (!row) {
        throw new MockStoreError(
          `${kind}: there is no record with the reference ${reference}`
        )
      }
      return toRecord(row)
    },
  }
}
