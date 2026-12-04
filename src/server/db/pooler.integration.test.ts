import { sql } from 'drizzle-orm'
import { Client, Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { requestHash } from '~domain/idempotency/hash'
import { setRoles } from '~server/authz/roles'
import { runIdempotent } from '~server/idempotency/store'
import { hitRateLimit } from '~server/http/rate-limit'
import { append, createHandlerRegistry, drain } from '~server/outbox'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { defineContract } from '~server/http/contract'
import { defineRoute } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  sessionHeaders,
  signIn,
  TEST_ORIGIN,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { z } from 'zod'

import { POST as verifyStepUp } from '../../app/api/v1/step-up/verify/route'

import { createDb, withTx, type Db } from './client'
import { readSnapshot } from './snapshot'

// The app's database work, through a stand-in for a pooler in
// transaction mode, the kind a hosted serverless Postgres puts in front
// of the database (docs/deploy.md).
//
// Such a pooler gives a transaction one server connection from BEGIN
// to COMMIT, and a statement outside a transaction one connection for
// that statement. The next one may get another connection, and the
// connection goes to another client after. So two things must hold:
//
// - the work never needs anything from an earlier transaction's
//   session: here every transaction and statement goes to the next
//   connection in turn, never the one before;
// - the work leaves nothing on a session: afterwards each connection is
//   asked what it still holds.
//
// src/server/db/session-state.test.ts reads the source for the same.

const SERVERS = 3

/** What a server connection holds after its client has gone. */
interface SessionState {
  advisoryLocks: number
  channels: number
  preparedStatements: number
  temporaryTables: number
  settings: string[]
}

/**
 * A pool that behaves as a pooler in transaction mode does: a fixed set
 * of server connections, handed out in turn, one transaction or one
 * statement at a time.
 */
function transactionModePool(url: string) {
  const servers = Array.from(
    { length: SERVERS },
    () => new Client({ connectionString: url })
  )
  const busy = new Set<Client>()
  const waiting: (() => void)[] = []
  let next = 0

  async function take(): Promise<Client> {
    for (;;) {
      for (let i = 0; i < SERVERS; i += 1) {
        const index = (next + i) % SERVERS
        const server = servers[index]
        if (busy.has(server)) continue
        busy.add(server)
        next = index + 1
        return server
      }
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
  }

  function give(server: Client) {
    busy.delete(server)
    waiting.shift()?.()
  }

  // Drizzle runs a transaction on pool.connect() when its client is a
  // pg Pool, and anything else with pool.query(). So this is one.
  const pool = Object.create(Pool.prototype) as Pool
  Object.assign(pool, {
    async connect(): Promise<PoolClient> {
      const server = await take()
      return {
        query: (...args: unknown[]) =>
          (server.query as (...a: unknown[]) => unknown)(...args),
        release: () => give(server),
      } as unknown as PoolClient
    },
    async query(...args: unknown[]) {
      const server = await take()
      try {
        return await (server.query as (...a: unknown[]) => unknown)(...args)
      } finally {
        give(server)
      }
    },
    on: () => pool,
    async end() {
      await Promise.all(servers.map((server) => server.end()))
    },
  })

  return {
    pool,
    start: () => Promise.all(servers.map((server) => server.connect())),
    /** Runs a statement on every server connection, past the pooler. */
    onEach: (text: string) =>
      Promise.all(servers.map((server) => server.query(text))),
    /** What each server connection holds now. */
    states: () =>
      Promise.all(
        servers.map(async (server): Promise<SessionState> => {
          const { rows } = await server.query<{
            advisory_locks: number
            channels: number
            prepared_statements: number
            temporary_tables: number
            settings: string[]
          }>(`
            SELECT
              (SELECT count(*)::int FROM pg_locks
                WHERE pid = pg_backend_pid() AND locktype = 'advisory')
                AS advisory_locks,
              (SELECT count(*)::int FROM pg_listening_channels())
                AS channels,
              (SELECT count(*)::int FROM pg_prepared_statements)
                AS prepared_statements,
              (SELECT count(*)::int FROM pg_class
                WHERE relnamespace = pg_my_temp_schema())
                AS temporary_tables,
              (SELECT coalesce(array_agg(name ORDER BY name), '{}')
                FROM pg_settings WHERE source = 'session')
                AS settings
          `)
          const [row] = rows
          return {
            advisoryLocks: row.advisory_locks,
            channels: row.channels,
            preparedStatements: row.prepared_statements,
            temporaryTables: row.temporary_tables,
            settings: row.settings,
          }
        })
      ),
  }
}

const CLEAN: SessionState = {
  advisoryLocks: 0,
  channels: 0,
  preparedStatements: 0,
  temporaryTables: 0,
  settings: [],
}

let t: TestDb
let pooler: ReturnType<typeof transactionModePool>
let db: Db

beforeAll(async () => {
  t = await createTestDb()
  pooler = transactionModePool(t.url)
  await pooler.start()
  db = createDb(pooler.pool)
})

afterAll(async () => {
  await pooler.pool.end()
  await t.close()
})

describe('the stand-in pooler', () => {
  it('hands each transaction and each statement to the next connection', async () => {
    const backends: number[] = []
    for (let i = 0; i < SERVERS * 2; i += 1) {
      const { rows } = await db.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`
      )
      backends.push(rows[0].pid)
    }
    expect(new Set(backends).size).toBe(SERVERS)
    for (let i = 1; i < backends.length; i += 1) {
      expect(backends[i]).not.toBe(backends[i - 1])
    }
  })

  it('sees what a session keeps, so a clean result means something', async () => {
    // Left on a connection on purpose
    await db.execute(sql`SELECT pg_advisory_lock(42)`)
    await db.execute(sql`SET statement_timeout = '5s'`)
    const states = await pooler.states()
    expect(states.filter((state) => state.advisoryLocks > 0)).toHaveLength(1)
    expect(
      states.filter((state) => state.settings.includes('statement_timeout'))
    ).toHaveLength(1)

    // Through the pooler the unlock lands on another connection, and
    // does nothing: this is why the app never takes such a lock
    const { rows } = await db.execute<{ released: boolean }>(
      sql`SELECT pg_advisory_unlock(42) AS released`
    )
    expect(rows[0].released).toBe(false)

    await pooler.onEach('SELECT pg_advisory_unlock_all()')
    await pooler.onEach('RESET statement_timeout')
    expect(await pooler.states()).toEqual(Array(SERVERS).fill(CLEAN))
  })
})

describe('the app through a pooler in transaction mode', () => {
  it('reads a snapshot: repeatable read and read only, on one connection', async () => {
    const seen = await readSnapshot(db, async (tx) => {
      const pids = new Set<number>()
      const settings: string[] = []
      for (const name of ['transaction_isolation', 'transaction_read_only']) {
        const { rows } = await tx.execute<{ pid: number; value: string }>(
          sql`SELECT pg_backend_pid() AS pid, current_setting(${name}) AS value`
        )
        pids.add(rows[0].pid)
        settings.push(rows[0].value)
      }
      return { pids, settings }
    })
    expect(seen.pids.size).toBe(1)
    expect(seen.settings).toEqual(['repeatable read', 'on'])
    expect(await pooler.states()).toEqual(Array(SERVERS).fill(CLEAN))
  })

  it('appends to the outbox and drains it, with its locks, and leaves every session clean', async () => {
    const handled: string[] = []
    const handlers = createHandlerRegistry().register(
      'test.pooled',
      async (tx, event) => {
        // The handler runs in the drain's transaction, under its lock
        await tx.execute(sql`SELECT 1`)
        handled.push(event.aggregateId)
      }
    )
    for (const aggregateId of ['a', 'b', 'c', 'a']) {
      await withTx(db, (tx) =>
        append(tx, {
          aggregateType: 'thing',
          aggregateId,
          type: 'test.pooled',
          key: `${aggregateId}:${handled.length}:${Math.random()}`,
          payload: {},
        })
      )
    }
    const result = await drain(db, {
      budgetMs: 20_000,
      batchSize: 2,
      workerId: 'pooled',
      handlers,
      random: () => 0.5,
    })
    expect(result).toMatchObject({ claimed: 4, done: 4, dead: 0, retried: 0 })
    expect(handled.sort()).toEqual(['a', 'a', 'b', 'c'])
    expect(await pooler.states()).toEqual(Array(SERVERS).fill(CLEAN))
  })

  it('runs an idempotent write, a rate limit and a role change, and leaves every session clean', async () => {
    const key = crypto.randomUUID()
    const run = () =>
      runIdempotent(
        {
          db,
          namespace: 'pooledWrite',
          principalId: 'user_pooled',
          key,
          requestHash: requestHash({
            method: 'POST',
            path: '/api/test',
            body: { n: 1 },
          }),
        },
        async () => ({ status: 201, body: { ok: true } })
      )
    expect((await run()).outcome).toBe('execute')
    expect((await run()).outcome).toBe('replay')

    for (let i = 0; i < 4; i += 1) {
      await hitRateLimit(db, {
        key: 'pooled:limit',
        rule: { limit: 10, windowSeconds: 60 },
      })
    }

    await withTx(db, (tx) =>
      setRoles(tx, {
        userId: 'user_pooled',
        roles: ['ops_reviewer'],
        grantedBy: 'test',
      })
    )
    expect(await pooler.states()).toEqual(Array(SERVERS).fill(CLEAN))
  })

  it('signs a person in with their second factor, verifies for step-up and makes the write it guards, and leaves every session clean', async () => {
    // Better Auth and its adapter on the database behind the pooler
    const behindPooler = { db } as TestDb
    const testAuth = createTestAuth(behindPooler)
    const totpSecret = 'test-only-pooled-authenticator'
    const user = await createTestUser(testAuth, behindPooler, { totpSecret })
    const cookie = await signIn(testAuth, { ...user, totpSecret })
    const session = await testAuth.adapter.getSession(sessionHeaders(cookie))
    expect(session?.user.id).toBe(user.id)

    // A write that needs a fresh second factor, as a withdrawal does
    const guarded = defineRoute(
      defineContract({
        operationId: 'testPooledGuardedWrite',
        method: 'POST',
        path: '/api/test/pooled',
        summary: 'A write behind step-up',
        tag: 'Test',
        auth: 'session',
        permission: null,
        stepUp: 'withdrawal:create',
        idempotent: true,
        resource: null,
        rateLimit: { limit: 100, windowSeconds: 60 },
        request: { body: z.object({ note: z.string() }) },
        responses: {
          201: { description: 'Done.', body: z.object({ ok: z.boolean() }) },
        },
      })
    )(async ({ audit, session: caller }) => {
      await audit({
        action: 'authz.roles.changed',
        entity: { type: 'user', id: caller.user.id },
      })
      return { status: 201, body: { ok: true } }
    })

    setRouteRuntime({
      databaseConfigured: true,
      db,
      auth: testAuth.adapter,
      stepUpEnforcement: 'on',
    })
    try {
      const post = (
        route: typeof verifyStepUp | typeof guarded,
        path: string,
        body: unknown
      ) => {
        const headers = sessionHeaders(cookie)
        headers.set('content-type', 'application/json')
        headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
        return route(
          new Request(`${TEST_ORIGIN}${path}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({}) }
        )
      }
      const verified = await post(verifyStepUp, '/api/v1/step-up/verify', {
        scope: 'withdrawal:create',
        method: 'totp',
        code: await currentTotp(totpSecret),
      })
      expect(verified.status).toBe(200)
      const written = await post(guarded, '/api/test/pooled', { note: 'x' })
      expect(written.status).toBe(201)
      // The grant was spent by that write
      const again = await post(guarded, '/api/test/pooled', { note: 'y' })
      expect(again.status).toBe(403)
    } finally {
      setRouteRuntime(undefined)
    }
    expect(await pooler.states()).toEqual(Array(SERVERS).fill(CLEAN))
  })
})
