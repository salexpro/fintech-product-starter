import { eq, sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'
import { z } from 'zod'

import { PROBLEM_CONTENT_TYPE, type Problem } from '~lib/api/problem'
import { withTx, type Tx } from '~server/db/client'
import { rowVersion } from '~server/db/schema/columns'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { defineContract } from './contract'
import {
  expectedVersionSchema,
  staleRecordProblem,
  versionSchema,
} from './contracts/shared'
import { defineRoute, type RouteContext } from './define-route'
import { assertFresh } from './fresh'
import { ApiProblem } from './problem'
import { setRouteRuntime } from './runtime'

// The convention for rows that people act on, end to end: a version
// column that the database bumps, a request that says which version it
// saw, and a 409 when the two differ. A table and a route made for the
// purpose stand in for a flow's own.

const ORIGIN = 'http://localhost:3000'

/** A record a member of staff decides, as a hold will be. */
const reviews = pgTable('test_reviews', {
  id: text('id').primaryKey(),
  status: text('status').notNull().default('open'),
  note: text('note'),
  version: rowVersion(),
})

/** Another versioned record, for an update that joins the two. */
const batches = pgTable('test_batches', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  version: rowVersion(),
})

let t: TestDb
let memory: MemoryAuth

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  await t.db.execute(sql`
    CREATE TABLE test_reviews (
      id text PRIMARY KEY,
      status text NOT NULL DEFAULT 'open',
      note text,
      version integer NOT NULL DEFAULT 1
    )
  `)
  await t.db.execute(sql`
    CREATE TABLE test_batches (
      id text PRIMARY KEY,
      label text NOT NULL,
      version integer NOT NULL DEFAULT 1
    )
  `)
  // What the custom migration of a versioned table does
  await t.db.execute(sql`SELECT attach_row_version('test_reviews')`)
  await t.db.execute(sql`SELECT attach_row_version('test_batches')`)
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

afterEach(() => setRouteRuntime(undefined))

const decideContract = defineContract({
  operationId: 'testDecideReview',
  method: 'POST',
  path: '/api/test/reviews/{reviewId}/decide',
  summary: 'Decide a review',
  tag: 'Test',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {
    params: z.object({ reviewId: z.string() }),
    body: z.object({
      decision: z.enum(['approved', 'declined']),
      expectedVersion: expectedVersionSchema,
    }),
  },
  responses: {
    200: {
      description: 'Decided.',
      body: z.object({
        id: z.string(),
        status: z.string(),
        version: versionSchema,
      }),
    },
  },
  problems: [
    staleRecordProblem,
    {
      status: 409,
      code: 'ROLE_CHANGE_OWN_ADMIN',
      description: 'Stands in for a business refusal with a code of its own.',
    },
  ],
})

const decideRoute = defineRoute(decideContract)(async ({
  db,
  params,
  body,
}) => {
  const tx = db as Tx
  const [review] = await tx
    .select()
    .from(reviews)
    .where(eq(reviews.id, params.reviewId))
    .for('update')
  if (!review) {
    throw new ApiProblem({ status: 404, code: 'NOT_FOUND' })
  }
  // First: is this still the row the person looked at?
  assertFresh(review.version, body.expectedVersion)
  // Then: does the record itself allow it? That is a business answer,
  // with a code of its own, and reloading does not change it.
  if (review.status !== 'open') {
    throw new ApiProblem({
      status: 409,
      code: 'ROLE_CHANGE_OWN_ADMIN',
      detail: 'This review was already decided.',
    })
  }
  const [decided] = await tx
    .update(reviews)
    .set({ status: body.decision })
    .where(eq(reviews.id, review.id))
    .returning()
  return {
    status: 200,
    body: { id: decided.id, status: decided.status, version: decided.version },
  }
})

let counter = 0

async function newReview() {
  counter += 1
  const [row] = await t.db
    .insert(reviews)
    .values({ id: `review_${counter}_${Date.now()}` })
    .returning()
  return row
}

const rowOf = async (id: string) =>
  (await t.db.select().from(reviews).where(eq(reviews.id, id)))[0]

function decide(
  reviewId: string,
  body: unknown,
  caller = memory.signIn(memory.addUser().id)
) {
  const headers = new Headers(caller.headers)
  headers.set('content-type', 'application/json')
  const context: RouteContext = { params: Promise.resolve({ reviewId }) }
  return decideRoute(
    new Request(`${ORIGIN}/api/test/reviews/${reviewId}/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    context
  )
}

const problemOf = async (response: Response) => {
  expect(response.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE)
  return (await response.json()) as Problem
}

describe('a version column', () => {
  it('starts at 1 and goes up by one on every update, without being asked', async () => {
    const review = await newReview()
    expect(review.version).toBe(1)

    const [first] = await t.db
      .update(reviews)
      .set({ note: 'looked at it' })
      .where(eq(reviews.id, review.id))
      .returning()
    expect(first.version).toBe(2)

    const [second] = await t.db
      .update(reviews)
      .set({ note: 'looked again' })
      .where(eq(reviews.id, review.id))
      .returning()
    expect(second.version).toBe(3)
  })

  it('bumps each row of a change to many, by one', async () => {
    const a = await newReview()
    const b = await newReview()
    await t.db
      .update(reviews)
      .set({ note: 'first pass' })
      .where(eq(reviews.id, a.id))

    await t.db
      .update(reviews)
      .set({ note: 'both' })
      .where(sql`${reviews.id} in (${a.id}, ${b.id})`)

    expect((await rowOf(a.id)).version).toBe(3)
    expect((await rowOf(b.id)).version).toBe(2)
  })

  it('counts updates that arrive together, and loses none', async () => {
    const review = await newReview()
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        t.db
          .update(reviews)
          .set({ note: `change ${index}` })
          .where(eq(reviews.id, review.id))
      )
    )
    expect((await rowOf(review.id)).version).toBe(11)
  })

  it('goes up by one for a statement written by hand, as well', async () => {
    const review = await newReview()
    await t.db.execute(
      sql`UPDATE test_reviews SET note = 'by hand' WHERE id = ${review.id}`
    )
    expect((await rowOf(review.id)).version).toBe(2)
  })

  it('goes up by one when the update sets the version itself', async () => {
    const review = await newReview()
    const [updated] = await t.db
      .update(reviews)
      .set({ note: 'kept the version', version: review.version })
      .where(eq(reviews.id, review.id))
      .returning()
    expect(updated.version).toBe(2)

    // An old habit, by hand: still one, not two
    await t.db.execute(
      sql`UPDATE test_reviews SET note = 'by hand', version = version + 1 WHERE id = ${review.id}`
    )
    expect((await rowOf(review.id)).version).toBe(3)

    // A value from somewhere else is not taken either
    await t.db
      .update(reviews)
      .set({ version: 100 })
      .where(eq(reviews.id, review.id))
    expect((await rowOf(review.id)).version).toBe(4)
  })

  it('goes up by one when the update writes back a spread of the row', async () => {
    const review = await newReview()
    const [updated] = await t.db
      .update(reviews)
      .set({ ...review, note: 'spread' })
      .where(eq(reviews.id, review.id))
      .returning()
    expect(updated).toMatchObject({ note: 'spread', version: 2 })
  })

  it('goes up by one when an insert meets the row and updates it', async () => {
    const review = await newReview()
    const upsert = (note: string) =>
      t.db
        .insert(reviews)
        .values({ id: review.id, note })
        .onConflictDoUpdate({ target: reviews.id, set: { note } })
        .returning()

    expect((await upsert('first'))[0]).toMatchObject({
      note: 'first',
      version: 2,
    })
    expect((await upsert('second'))[0]).toMatchObject({
      note: 'second',
      version: 3,
    })
  })

  it('goes up by one for the updated row of an UPDATE ... FROM, and leaves the joined row alone', async () => {
    const review = await newReview()
    await t.db.insert(batches).values({ id: review.id, label: 'batch one' })

    const updated = await t.db
      .update(reviews)
      .set({ note: sql`${batches.label}` })
      .from(batches)
      .where(eq(batches.id, reviews.id))
      .returning({ note: reviews.note, version: reviews.version })
    expect(updated).toEqual([{ note: 'batch one', version: 2 }])

    const [batch] = await t.db
      .select()
      .from(batches)
      .where(eq(batches.id, review.id))
    expect(batch.version).toBe(1)
  })
})

describe('a write that says which version it saw', () => {
  it('goes through when the row is as the caller saw it, and answers with the new version', async () => {
    const review = await newReview()

    const response = await decide(review.id, {
      decision: 'approved',
      expectedVersion: review.version,
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: review.id,
      status: 'approved',
      version: 2,
    })
  })

  it('answers 409 STALE_RECORD when the row changed in between, and changes nothing', async () => {
    const review = await newReview()
    // Someone else, or a background step, touches the row
    await t.db
      .update(reviews)
      .set({ note: 'a colleague added a note' })
      .where(eq(reviews.id, review.id))

    const response = await decide(review.id, {
      decision: 'approved',
      expectedVersion: review.version,
    })

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      title: 'Conflict',
      code: 'STALE_RECORD',
      detail: 'This changed since you loaded it. Reload and try again.',
    })
    expect(await rowOf(review.id)).toMatchObject({ status: 'open', version: 2 })
  })

  it('goes through after a reload, with the version the row has now', async () => {
    const review = await newReview()
    await t.db
      .update(reviews)
      .set({ note: 'a colleague added a note' })
      .where(eq(reviews.id, review.id))
    expect(
      (await decide(review.id, { decision: 'approved', expectedVersion: 1 }))
        .status
    ).toBe(409)

    const reloaded = await rowOf(review.id)
    const response = await decide(review.id, {
      decision: 'approved',
      expectedVersion: reloaded.version,
    })
    expect(response.status).toBe(200)
  })

  it('lets one of two people who decide at once through, and tells the other to reload', async () => {
    const review = await newReview()

    const responses = await Promise.all([
      decide(review.id, { decision: 'approved', expectedVersion: 1 }),
      decide(review.id, { decision: 'declined', expectedVersion: 1 }),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ])
    const refused = responses.find((response) => response.status === 409)!
    expect((await problemOf(refused)).code).toBe('STALE_RECORD')
    const won = responses.find((response) => response.status === 200)!
    expect((await rowOf(review.id)).status).toBe(
      ((await won.json()) as { status: string }).status
    )
  })

  it('refuses the second of two writers who saw the same version, when each writes back a spread of the row', async () => {
    const review = await newReview()
    // Both load the record and see version 1
    const seenByFirst = await rowOf(review.id)
    const seenBySecond = await rowOf(review.id)

    const write = (seen: typeof review, status: string) =>
      withTx(t.db, async (tx) => {
        const [locked] = await tx
          .select()
          .from(reviews)
          .where(eq(reviews.id, seen.id))
          .for('update')
        assertFresh(locked.version, seen.version)
        // The row read under lock, written back with one field changed
        await tx
          .update(reviews)
          .set({ ...locked, status })
          .where(eq(reviews.id, seen.id))
      })

    await write(seenByFirst, 'approved')
    await expect(write(seenBySecond, 'declined')).rejects.toMatchObject({
      status: 409,
      code: 'STALE_RECORD',
    })
    expect(await rowOf(review.id)).toMatchObject({
      status: 'approved',
      version: 2,
    })
  })

  it('tells a stale row apart from a refusal of the record itself', async () => {
    const review = await newReview()
    await decide(review.id, { decision: 'approved', expectedVersion: 1 })

    // Still on the old version: reload first
    const stale = await decide(review.id, {
      decision: 'declined',
      expectedVersion: 1,
    })
    expect((await problemOf(stale)).code).toBe('STALE_RECORD')

    // Reloaded, and the record says no for a reason of its own. That
    // is a 409 too, with another code, and reloading does not help.
    const decided = await decide(review.id, {
      decision: 'declined',
      expectedVersion: 2,
    })
    expect(decided.status).toBe(409)
    expect(await problemOf(decided)).toMatchObject({
      code: 'ROLE_CHANGE_OWN_ADMIN',
      detail: 'This review was already decided.',
    })
  })

  it.each([0, -1, 1.5, '1', null])(
    'refuses %j as the expected version before it looks at the row',
    async (expectedVersion) => {
      const review = await newReview()
      const response = await decide(review.id, {
        decision: 'approved',
        expectedVersion,
      })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).errors).toEqual([
        { path: 'expectedVersion', message: expect.any(String) },
      ])
    }
  )

  it('refuses a request that leaves the version out', async () => {
    const review = await newReview()
    const response = await decide(review.id, { decision: 'approved' })
    expect(response.status).toBe(422)
    expect((await rowOf(review.id)).status).toBe('open')
  })
})
