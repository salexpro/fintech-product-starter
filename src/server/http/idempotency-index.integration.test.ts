import { eq, sql } from 'drizzle-orm'
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { z } from 'zod'

import { isSpentIdempotencyKeyError } from '~lib/api/idempotency'
import { PROBLEM_CONTENT_TYPE, type Problem } from '~lib/api/problem'
import type { Tx } from '~server/db/client'
import { isIdempotencyKeyViolation } from '~server/db/errors'
import { REQUEST_TABLES } from '~server/db/record-id'
import { idempotencyRecords } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { defineContract } from './contract'
import { defineRoute, type RouteContext } from './define-route'
import { setRouteRuntime } from './runtime'

// Layer 3 of idempotency (ADR 0005): the record a route creates keeps
// the client's key, under a partial unique index. When the idempotency
// record is gone, purged after 24 hours, the same request reaches that
// index. The answer must be the 409 that tells the client its key is
// spent, not a 500 it would retry forever. A table made for the
// purpose stands in for a flow's own.

const ORIGIN = 'http://localhost:3000'

const payments = pgTable('test_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  customer: text('customer').notNull(),
  idempotencyKey: uuid('idempotency_key'),
  reference: text('reference').notNull(),
})

let t: TestDb
let memory: MemoryAuth

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  await t.db.execute(sql`
    CREATE TABLE test_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer text NOT NULL,
      idempotency_key uuid,
      reference text NOT NULL
    )
  `)
  // Named by the convention: <table>_idempotency_key
  await t.db.execute(sql`
    CREATE UNIQUE INDEX test_payments_idempotency_key
      ON test_payments (customer, idempotency_key)
      WHERE idempotency_key IS NOT NULL
  `)
  // Another unique index, which is not about the key
  await t.db.execute(sql`
    CREATE UNIQUE INDEX test_payments_reference_key
      ON test_payments (reference)
  `)
})

afterAll(() => t.close())

beforeEach(() => {
  memory = createMemoryAuth()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
  })
})

afterEach(() => {
  setRouteRuntime(undefined)
  vi.restoreAllMocks()
})

const createContract = defineContract({
  operationId: 'testCreatePayment',
  method: 'POST',
  path: '/api/test/payments',
  summary: 'Create a payment',
  tag: 'Test',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: null,
  request: { body: z.object({ reference: z.string() }) },
  responses: {
    201: { description: 'Created.', body: z.object({ id: z.string() }) },
  },
})

const createRoute = defineRoute(createContract)(async ({
  db,
  body,
  session,
  request,
}) => {
  const [payment] = await (db as Tx)
    .insert(payments)
    .values({
      customer: session.user.id,
      idempotencyKey: request.headers.get('idempotency-key'),
      reference: body.reference,
    })
    .returning()
  return { status: 201, body: { id: payment.id } }
})

function create(
  caller: ReturnType<MemoryAuth['signIn']>,
  key: string,
  reference: string
) {
  const headers = new Headers(caller.headers)
  headers.set('content-type', 'application/json')
  headers.set('idempotency-key', key)
  const context: RouteContext = { params: Promise.resolve({}) }
  return createRoute(
    new Request(`${ORIGIN}/api/test/payments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reference }),
    }),
    context
  )
}

/** What the 24 hour purge does to the record of a key. */
const purgeRecordOf = (key: string) =>
  t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

describe('a key whose idempotency record is gone', () => {
  it('is answered as spent, with a 409 the client drops its key on', async () => {
    const caller = memory.signIn(memory.addUser().id)
    const key = crypto.randomUUID()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect((await create(caller, key, `ref_${key}`)).status).toBe(201)
    await purgeRecordOf(key)

    const again = await create(caller, key, `ref_${key}`)

    expect(again.status).toBe(409)
    expect(again.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE)
    const problem = (await again.json()) as Problem
    expect(problem).toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' })
    expect(
      isSpentIdempotencyKeyError({ status: 409, code: problem.code })
    ).toBe(true)
    // Not a bug: nothing in the error log
    expect(
      log.mock.calls.filter((call) => String(call[0]).includes('api.error'))
    ).toEqual([])
    // And still one payment
    expect(
      await t.db.select().from(payments).where(eq(payments.idempotencyKey, key))
    ).toHaveLength(1)
  })

  it('is not mixed up with another unique index, which stays a 500', async () => {
    const caller = memory.signIn(memory.addUser().id)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reference = `ref_${crypto.randomUUID()}`
    expect((await create(caller, crypto.randomUUID(), reference)).status).toBe(
      201
    )
    const clash = await create(caller, crypto.randomUUID(), reference)
    expect(clash.status).toBe(500)

    // The log names the cause, and holds no parameter of the query
    const logged = log.mock.calls.map((call) => String(call[0])).join('\n')
    expect(logged).toContain('api.error')
    expect(logged).toContain('test_payments_reference_key')
    expect(logged).not.toContain(reference)
  })
})

describe('the primary keys made from an idempotency key', () => {
  it('are the ones a repeated key is recognised by, under the names in the database', async () => {
    const { rows } = await t.db.execute<{ name: string; table: string }>(sql`
      SELECT conname AS name, conrelid::regclass::text AS table
        FROM pg_constraint
       WHERE contype = 'p' AND connamespace = current_schema()::regnamespace
    `)
    const recognised = rows
      .filter(({ name }) =>
        isIdempotencyKeyViolation(
          Object.assign(new Error('x'), { code: '23505', constraint: name })
        )
      )
      .map((row) => row.table)
    expect(recognised.sort()).toEqual([...REQUEST_TABLES].sort())
  })
})

describe('unique indexes on an idempotency key', () => {
  /** The unique indexes with an idempotency_key column whose name breaks the convention. */
  async function misnamed() {
    const { rows } = await t.db.execute<{ name: string }>(sql`
      SELECT i.relname AS name
        FROM pg_index x
        JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_class c ON c.oid = x.indrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema()
         AND x.indisunique
         AND EXISTS (
               SELECT 1 FROM pg_attribute a
                WHERE a.attrelid = c.oid
                  AND a.attnum = ANY (x.indkey)
                  AND a.attname = 'idempotency_key'
             )
         AND i.relname NOT LIKE '%\\_idempotency\\_key'
       ORDER BY i.relname
    `)
    return rows.map((row) => row.name)
  }

  it('are named <table>_idempotency_key, every one in the schema', async () => {
    expect(await misnamed()).toEqual([])
  })

  it('are checked: one named otherwise is caught', async () => {
    await t.db.execute(sql`
      CREATE TABLE test_misnamed (customer text, idempotency_key uuid)
    `)
    await t.db.execute(sql`
      CREATE UNIQUE INDEX test_misnamed_by_key
        ON test_misnamed (customer, idempotency_key)
        WHERE idempotency_key IS NOT NULL
    `)
    expect(await misnamed()).toEqual(['test_misnamed_by_key'])
    await t.db.execute(sql`DROP TABLE test_misnamed`)
  })
})
