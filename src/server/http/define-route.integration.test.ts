import { and, eq, sql } from 'drizzle-orm'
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

import { requestDigest } from '~domain/step-up/digest'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { PROBLEM_CONTENT_TYPE, type Problem } from '~lib/api/problem'
import type { AuthSession } from '~server/auth/adapter'
import { setRoles } from '~server/authz/roles'
import {
  createDb,
  createPool,
  REQUEST_LOCK_WAIT_MS,
  withTx,
} from '~server/db/client'
import {
  auditLog,
  idempotencyRecords,
  rateLimitBuckets,
  stepUpGrants,
} from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { giveGrant } from '~test/setup/test-step-up'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { ContractError, defineContract, problemsOf } from './contract'
import { defineRoute, type RouteContext } from './define-route'
import { ApiProblem } from './problem'
import { setRouteRuntime, type RouteRuntime } from './runtime'

// The pipeline, tested through routes made for the purpose. The routes
// of the app are tested in src/app/api.

const ORIGIN = 'http://localhost:3000'

let t: TestDb
let memory: MemoryAuth
let clock: Date
let runtime: Partial<RouteRuntime>

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  // A record that can fail after it was made, for the replay check
  await t.db.execute(
    sql`CREATE TABLE test_parcels (id text PRIMARY KEY, status text NOT NULL)`
  )
})

afterAll(() => t.close())

beforeEach(() => {
  memory = createMemoryAuth()
  clock = new Date()
  runtime = {
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  }
  setRouteRuntime(runtime)
})

afterEach(() => setRouteRuntime(undefined))

const noParams: RouteContext = { params: Promise.resolve({}) }

/** How often each test route's handler ran. */
const calls = {
  write: 0,
  read: 0,
  publicRead: 0,
  parcel: 0,
  cron: 0,
  ops: 0,
}

const noteBody = z.object({
  note: z.string().min(1).max(80),
  fail: z.enum(['problem', 'bug', 'bad-response']).optional(),
})

// A single-use scope, so that spending shows
const writeContract = defineContract({
  operationId: 'testWrite',
  method: 'POST',
  path: '/api/test/notes',
  summary: 'A protected, idempotent write',
  tag: 'Test',
  auth: 'session',
  permission: 'ops:roles:assign',
  stepUp: 'withdrawal:create',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 1000, windowSeconds: 60 },
  request: { body: noteBody },
  responses: {
    201: {
      description: 'Written.',
      body: z.object({ note: z.string(), by: z.string() }),
    },
  },
})

/** Makes the next write fail after it wrote, whatever it was sent. */
let breakNext = false

const writeRoute = defineRoute(writeContract)(async ({
  body,
  session,
  audit,
}) => {
  calls.write += 1
  // The write: one audit row, found again by its entity id
  await audit({
    action: 'authz.roles.changed',
    entity: { type: 'user', id: body.note },
  })
  if (body.fail === 'problem') {
    throw new ApiProblem({
      status: 409,
      code: 'ROLE_CHANGE_OWN_ADMIN',
      detail: 'Not like this.',
    })
  }
  if (body.fail === 'bug') throw new Error('secret internal detail')
  if (breakNext) {
    breakNext = false
    throw new Error('it broke')
  }
  if (body.fail === 'bad-response') {
    return { status: 201, body: { note: 42 as unknown as string, by: '' } }
  }
  return { status: 201, body: { note: body.note, by: session.user.id } }
})

const limitedContract = defineContract({
  operationId: 'testLimited',
  method: 'GET',
  path: '/api/test/limited',
  summary: 'A read with a tight limit',
  tag: 'Test',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 2, windowSeconds: 60 },
  request: { query: z.object({ page: z.coerce.number().int().min(1) }) },
  responses: {
    200: { description: 'Read.', body: z.object({ page: z.number() }) },
  },
})

const limitedRoute = defineRoute(limitedContract)(async ({ query }) => {
  calls.read += 1
  return { status: 200, body: { page: query.page } }
})

// A read of the ops console: a person's session only
const opsReadContract = defineContract({
  operationId: 'testOpsRead',
  method: 'GET',
  path: '/api/ops/v1/test',
  summary: 'A read of the ops console',
  tag: 'Test',
  auth: 'session',
  permission: 'ops:outbox:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {},
  responses: {
    200: { description: 'Read.', body: z.object({ ok: z.boolean() }) },
  },
})

const opsReadRoute = defineRoute(opsReadContract)(async () => {
  calls.ops += 1
  return { status: 200, body: { ok: true } }
})

const publicContract = defineContract({
  operationId: 'testPublic',
  method: 'GET',
  path: '/api/test/public',
  summary: 'A public read',
  tag: 'Test',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {},
  responses: {
    200: { description: 'Read.', body: z.object({ signedIn: z.boolean() }) },
  },
})

const publicRoute = defineRoute(publicContract)(async ({ session }) => {
  calls.publicRead += 1
  return { status: 200, body: { signedIn: session !== null } }
})

// A write that makes a record which can fail later
const parcelContract = defineContract({
  operationId: 'testSendParcel',
  method: 'POST',
  path: '/api/test/parcels',
  summary: 'An idempotent write that makes a record',
  tag: 'Test',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'test_parcel',
  rateLimit: null,
  request: { body: z.object({ label: z.string() }) },
  responses: {
    201: { description: 'Made.', body: z.object({ id: z.string() }) },
  },
})

const parcelRoute = defineRoute(parcelContract, {
  isResourceClosed: async (tx, id) => {
    const found = await tx.execute<{ status: string }>(
      sql`SELECT status FROM test_parcels WHERE id = ${id}`
    )
    return ['failed', 'cancelled'].includes(found.rows[0]?.status ?? '')
  },
})(async ({ db }) => {
  calls.parcel += 1
  const id = `parcel_${crypto.randomUUID()}`
  await db.execute(
    sql`INSERT INTO test_parcels (id, status) VALUES (${id}, 'pending')`
  )
  return { status: 201, body: { id }, resource: { type: 'test_parcel', id } }
})

// Long enough for the environment check, and plainly not a real one
const CRON_SECRET = 'test-only-cron-secret-0001'

/** What the last run of the cron route was handed. */
const cronSaw: { db?: unknown; session?: unknown } = {}

const cronSettings = {
  summary: 'A route for a scheduler',
  tag: 'Test',
  auth: 'cron',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  request: {},
  responses: {
    200: { description: 'Ran.', body: z.object({ ran: z.boolean() }) },
  },
} as const

const cronContract = defineContract({
  ...cronSettings,
  operationId: 'testCron',
  method: 'POST',
  path: '/api/test/cron',
  rateLimit: { limit: 3, windowSeconds: 60 },
})

const cronRoute = defineRoute(cronContract)(async ({ db, session, audit }) => {
  calls.cron += 1
  cronSaw.db = db
  cronSaw.session = session
  await audit({
    action: 'outbox.event.requeued',
    entity: { type: 'outbox_event', id: 'cron-test' },
  })
  return { status: 200, body: { ran: true } }
})

// The platform's own scheduler calls with GET
const cronGetContract = defineContract({
  ...cronSettings,
  operationId: 'testCronGet',
  method: 'GET',
  path: '/api/test/cron',
  rateLimit: { limit: 1000, windowSeconds: 60 },
})

const cronGetRoute = defineRoute(cronGetContract)(async () => {
  calls.cron += 1
  return { status: 200, body: { ran: true } }
})

beforeEach(() => {
  calls.write = 0
  calls.read = 0
  calls.publicRead = 0
  calls.parcel = 0
  calls.cron = 0
  calls.ops = 0
  cronSaw.db = undefined
  cronSaw.session = undefined
})

interface Caller {
  session: AuthSession
  headers: Headers
}

/** A signed-in user who may call the write route, without a grant. */
async function admin(
  options: { credentialKind?: 'session' | 'api_key' } = {}
): Promise<Caller> {
  const user = memory.addUser({ totpCode: '123456' })
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles: ['ops_admin'], grantedBy: 'test' })
  )
  return memory.signIn(user.id, options)
}

/** What a test sends when it is not about what is sent. */
const NOTE = { note: 'a note' }

/** A grant for one body, sent to the write route. */
const grant = (caller: Caller, body: unknown = NOTE) =>
  giveGrant(t.db, {
    userId: caller.session.user.id,
    sessionId: caller.session.id,
    now: clock,
    target: {
      scope: 'withdrawal:create',
      requestDigest: requestDigest({ operationId: 'testWrite', body }),
    },
  })

function write(
  caller: Caller | null,
  body: unknown = NOTE,
  options: { key?: string | null; headers?: Record<string, string> } = {}
) {
  const headers = new Headers(caller?.headers)
  headers.set('content-type', 'application/json')
  if (options.key !== null) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value)
  }
  return writeRoute(
    new Request(`${ORIGIN}/api/test/notes`, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    noParams
  )
}

/** The same write, with a body that comes once `meanwhile` is over. */
function writeSlowly(
  caller: Caller,
  body: unknown,
  meanwhile: () => Promise<unknown>
) {
  const slow = new ReadableStream<Uint8Array>(
    {
      // Only once the route has let them in, and waits for the rest
      async pull(controller) {
        await meanwhile()
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)))
        controller.close()
      },
    },
    { highWaterMark: 0 }
  )
  const headers = new Headers(caller.headers)
  headers.set('content-type', 'application/json')
  headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
  return writeRoute(
    new Request(`${ORIGIN}/api/test/notes`, {
      method: 'POST',
      headers,
      body: slow,
      duplex: 'half',
    } as RequestInit),
    noParams
  )
}

const problemOf = async (response: Response) => {
  expect(response.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE)
  return (await response.json()) as Problem
}

const writesOf = (note: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityType, 'user'), eq(auditLog.entityId, note)))

describe('problem documents', () => {
  it('answers an error as application/problem+json with a stable code', async () => {
    const response = await write(null)
    expect(response.status).toBe(401)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const problem = await problemOf(response)
    expect(problem).toMatchObject({
      type: 'about:blank',
      title: 'Unauthorized',
      status: 401,
      code: 'UNAUTHENTICATED',
    })
    expect(problem.requestId).toBe(response.headers.get('x-request-id'))
  })

  it('keeps a request id the caller sent, and makes one otherwise', async () => {
    const given = await write(null, undefined, {
      headers: { 'x-request-id': 'req_from-client.1' },
    })
    expect(given.headers.get('x-request-id')).toBe('req_from-client.1')

    const forged = await write(null, undefined, {
      headers: { 'x-request-id': '<script>alert(1)</script>' },
    })
    expect(forged.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('sends a problem a handler throws as it is', async () => {
    const caller = await admin()
    const body = { note: 'p-1', fail: 'problem' }
    await grant(caller, body)
    const response = await write(caller, body)
    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'ROLE_CHANGE_OWN_ADMIN',
      detail: 'Not like this.',
    })
  })

  it('hides what a bug says and answers 500', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const caller = await admin()
    const body = { note: 'p-2', fail: 'bug' }
    await grant(caller, body)
    const response = await write(caller, body)
    expect(response.status).toBe(500)
    const text = JSON.stringify(await problemOf(response))
    expect(text).toContain('INTERNAL_ERROR')
    expect(text).not.toContain('secret internal detail')
    // The log has it, with the request id to find it by
    expect(error).toHaveBeenCalledOnce()
    expect(error.mock.calls[0][0]).toContain('secret internal detail')
    error.mockRestore()
  })

  it('refuses a handler answer that breaks the contract', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const caller = await admin()
    const body = { note: 'p-3', fail: 'bad-response' }
    await grant(caller, body)
    const response = await write(caller, body)
    expect(response.status).toBe(500)
    expect(await writesOf('p-3')).toHaveLength(0)
    error.mockRestore()
  })
})

describe('the order of checks', () => {
  it('1. auth: no session is a 401 before anything else is looked at', async () => {
    const response = await write(null, 'not json', { key: 'not-a-key' })
    expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
  })

  it('1. auth: a session without the permission is a 403', async () => {
    const user = memory.addUser()
    const caller = memory.signIn(user.id)
    await grant(caller)
    const response = await write(caller)
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect(calls.write).toBe(0)
  })

  it('1. auth: a write from another site is refused', async () => {
    const caller = await admin()
    await grant(caller)
    const fromElsewhere: Record<string, string>[] = [
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { origin: 'https://attacker.example.org' },
    ]
    for (const headers of fromElsewhere) {
      const response = await write(caller, undefined, { headers })
      expect(response.status).toBe(403)
      expect((await problemOf(response)).code).toBe('CROSS_SITE_REQUEST')
    }
    expect(calls.write).toBe(0)

    const sameOrigin = await write(caller, undefined, {
      headers: { 'sec-fetch-site': 'same-origin', origin: ORIGIN },
    })
    expect(sameOrigin.status).toBe(201)
  })

  it('2. rate limit: comes after auth, so strangers cannot use up a quota', async () => {
    const user = memory.addUser()
    const caller = memory.signIn(user.id)
    const read = (headers?: Headers) =>
      limitedRoute(
        new Request(`${ORIGIN}/api/test/limited?page=1`, { headers }),
        noParams
      )

    for (let i = 0; i < 5; i += 1) expect((await read()).status).toBe(401)
    expect((await read(caller.headers)).status).toBe(200)
    expect((await read(caller.headers)).status).toBe(200)

    const limited = await read(caller.headers)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await problemOf(limited)).toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: expect.any(Number),
    })
    expect(calls.read).toBe(2)
  })

  it('2. rate limit: counts per user', async () => {
    const read = (caller: Caller) =>
      limitedRoute(
        new Request(`${ORIGIN}/api/test/limited?page=1`, {
          headers: caller.headers,
        }),
        noParams
      )
    const first = memory.signIn(memory.addUser().id)
    const second = memory.signIn(memory.addUser().id)
    await read(first)
    await read(first)
    expect((await read(first)).status).toBe(429)
    expect((await read(second)).status).toBe(200)
  })

  it('2. rate limit: comes before the request is read', async () => {
    const caller = memory.signIn(memory.addUser().id)
    const bad = () =>
      limitedRoute(
        new Request(`${ORIGIN}/api/test/limited?page=zero`, {
          headers: caller.headers,
        }),
        noParams
      )
    expect((await bad()).status).toBe(422)
    expect((await bad()).status).toBe(422)
    expect((await bad()).status).toBe(429)
  })

  it('3. the request: names the fields that are wrong', async () => {
    const caller = await admin()
    const response = await write(caller, { note: '' })
    expect(response.status).toBe(422)
    const problem = await problemOf(response)
    expect(problem.code).toBe('VALIDATION_FAILED')
    expect(problem.errors).toEqual([
      { path: 'note', message: expect.any(String) },
    ])
  })

  it('3. the request: refuses a body that is not JSON, in content or in type', async () => {
    const caller = await admin()
    const notJson = await write(caller, '{"note":')
    expect(notJson.status).toBe(400)
    expect((await problemOf(notJson)).code).toBe('INVALID_JSON')

    const form = await write(caller, 'note=1', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    })
    expect(form.status).toBe(415)
    expect((await problemOf(form)).code).toBe('UNSUPPORTED_MEDIA_TYPE')

    const huge = await write(caller, { note: 'x'.repeat(70_000) })
    expect(huge.status).toBe(413)
  })

  it('3. the request: stops reading a body sent in chunks once it is too large', async () => {
    const caller = await admin()
    // No Content-Length, and far more than the limit if the route kept
    // reading
    let sent = 0
    const chunk = new TextEncoder().encode('x'.repeat(1024))
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength
        if (sent > 5_000_000) controller.close()
        else controller.enqueue(chunk)
      },
    })
    const headers = new Headers(caller.headers)
    headers.set('content-type', 'application/json')
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())

    const response = await writeRoute(
      new Request(`${ORIGIN}/api/test/notes`, {
        method: 'POST',
        headers,
        body,
        duplex: 'half',
      } as RequestInit),
      noParams
    )

    expect(response.status).toBe(413)
    expect((await problemOf(response)).code).toBe('PAYLOAD_TOO_LARGE')
    expect(sent).toBeLessThan(200_000)
  })

  it('3. the request: does nothing for a session that ended while its body was coming', async () => {
    const caller = await admin()
    const body = { note: 'came-too-late' }
    await grant(caller, body)
    const response = await writeSlowly(caller, body, () =>
      memory.adapter.sessions.revokeAll(t.db, caller.session.user.id)
    )
    expect(response.status).toBe(401)
    expect(await writesOf(body.note)).toEqual([])
  })

  it('3. the request: is checked before step-up, so nobody verifies for a request that cannot work', async () => {
    const caller = await admin()
    const response = await write(caller, { note: '' })
    expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
  })

  it('3. the request: needs an idempotency key that is a UUID', async () => {
    const caller = await admin()
    const missing = await write(caller, undefined, { key: null })
    expect(missing.status).toBe(400)
    expect((await problemOf(missing)).code).toBe('IDEMPOTENCY_KEY_REQUIRED')

    const invalid = await write(caller, undefined, { key: 'order-1042' })
    expect(invalid.status).toBe(400)
    expect((await problemOf(invalid)).code).toBe('IDEMPOTENCY_KEY_INVALID')
  })

  it('4. replay: comes before step-up, so a retry gets its answer after the grant is gone', async () => {
    const caller = await admin()
    const key = crypto.randomUUID()
    const body = { note: 'replay-1' }
    await grant(caller, body)

    const first = await write(caller, body, { key })
    expect(first.status).toBe(201)
    expect(first.headers.get('idempotent-replayed')).toBeNull()

    // The grant is spent. The same as a new request would be told to
    // verify...
    expect((await problemOf(await write(caller, body))).code).toBe(
      'STEP_UP_REQUIRED'
    )

    // ...and the retry of the finished one still gets its answer
    const retry = await write(caller, body, { key })
    expect(retry.status).toBe(201)
    expect(retry.headers.get('idempotent-replayed')).toBe('true')
    expect(await retry.json()).toEqual(await first.json())
    expect(calls.write).toBe(1)
    expect(await writesOf('replay-1')).toHaveLength(1)
  })

  it('4. replay: the same key with another body is a conflict, not a challenge', async () => {
    const caller = await admin()
    await grant(caller, { note: 'conflict-1' })
    const key = crypto.randomUUID()
    expect((await write(caller, { note: 'conflict-1' }, { key })).status).toBe(
      201
    )

    const response = await write(caller, { note: 'conflict-2' }, { key })
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('IDEMPOTENCY_CONFLICT')
  })

  it('5. step-up: a missing grant is a 403 that names the scope', async () => {
    const caller = await admin()
    const response = await write(caller)
    expect(response.status).toBe(403)
    expect(await problemOf(response)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'withdrawal:create',
      detail: 'Verify it is you to send a withdrawal.',
    })
    expect(calls.write).toBe(0)
  })

  it('5. step-up: the challenge stores nothing, so the same key works after verifying', async () => {
    const caller = await admin()
    const key = crypto.randomUUID()
    const body = { note: 'after-verify' }

    expect((await write(caller, body, { key })).status).toBe(403)
    expect(
      await t.db
        .select()
        .from(idempotencyRecords)
        .where(eq(idempotencyRecords.key, key))
    ).toHaveLength(0)

    await grant(caller, body)
    const retry = await write(caller, body, { key })
    expect(retry.status).toBe(201)
    expect(await retry.json()).toEqual({
      note: 'after-verify',
      by: caller.session.user.id,
    })
  })

  it('6. the handler: does not run for somebody whose roles were taken away while the body was coming', async () => {
    const caller = await admin()
    const userId = caller.session.user.id
    const body = { note: 'no-role-any-more' }
    await grant(caller, body)
    const response = await writeSlowly(caller, body, () =>
      withTx(t.db, (tx) =>
        setRoles(tx, { userId, roles: [], grantedBy: 'test' })
      )
    )
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect(await writesOf(body.note)).toEqual([])
  })
})

describe('an ops route', () => {
  const read = (caller: Caller) =>
    opsReadRoute(
      new Request(`${ORIGIN}/api/ops/v1/test`, { headers: caller.headers }),
      noParams
    )

  it("takes a person's session", async () => {
    const response = await read(await admin())
    expect(response.status).toBe(200)
    expect(calls.ops).toBe(1)
  })

  it('refuses a machine credential with a code of its own, and runs nothing', async () => {
    const response = await read(await admin({ credentialKind: 'api_key' }))
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('OPS_SESSION_REQUIRED')
    expect(calls.ops).toBe(0)
  })

  it('lists the refusal in its problems, and a customer route does not', () => {
    const codes = (contract: Parameters<typeof problemsOf>[0]) =>
      problemsOf(contract).map((problem) => problem.code)
    expect(codes(opsReadContract)).toContain('OPS_SESSION_REQUIRED')
    expect(codes(writeContract)).not.toContain('OPS_SESSION_REQUIRED')
  })
})

describe('step-up through a route', () => {
  it('lets through the request the code was for, and no other', async () => {
    const caller = await admin()
    await grant(caller, { note: 'pay 5.00' })

    const other = await write(caller, { note: 'pay 6.00' })
    expect(other.status).toBe(403)
    // The same answer as without a code, so it says nothing about one
    expect(await problemOf(other)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'withdrawal:create',
      detail: 'Verify it is you to send a withdrawal.',
    })
    expect(calls.write).toBe(0)

    expect((await write(caller, { note: 'pay 5.00' })).status).toBe(201)
    expect(await writesOf('pay 6.00')).toHaveLength(0)
  })

  it('compares what the handler gets: a field the contract drops changes nothing', async () => {
    const caller = await admin()
    await grant(caller, { note: 'pay 7.00' })
    const response = await write(caller, { note: 'pay 7.00', unknown: true })
    expect(response.status).toBe(201)
  })

  it('refuses a grant that expired, belongs to another scope, user or session', async () => {
    const caller = await admin()

    const expired = await grant(caller)
    clock = new Date(expired.expiresAt.getTime())
    expect((await write(caller)).status).toBe(403)

    await giveGrant(t.db, {
      userId: caller.session.user.id,
      sessionId: caller.session.id,
      now: clock,
      scope: 'security:change',
    })
    expect((await write(caller)).status).toBe(403)

    const other = await admin()
    await grant(other)
    expect((await write(caller)).status).toBe(403)

    const secondSession = memory.signIn(caller.session.user.id)
    await grant(secondSession)
    expect((await write(caller)).status).toBe(403)
    expect(calls.write).toBe(0)
  })

  it('refuses a credential that cannot show a prompt with a 400', async () => {
    const caller = await admin({ credentialKind: 'api_key' })
    await grant(caller)
    const response = await write(caller)
    expect(response.status).toBe(400)
    expect(await problemOf(response)).toMatchObject({
      code: 'STEP_UP_NOT_SUPPORTED',
      scope: 'withdrawal:create',
    })
    expect(calls.write).toBe(0)
  })

  it('answers 503 when the grant cannot be checked, and runs nothing', async () => {
    const broken = await createTestDb()
    try {
      setRouteRuntime({ ...runtime, db: broken.db })
      const caller = await admin()
      // The table goes away after auth has what it needs
      await withTx(broken.db, (tx) =>
        setRoles(tx, {
          userId: caller.session.user.id,
          roles: ['ops_admin'],
          grantedBy: 'test',
        })
      )
      await broken.db.execute(sql`DROP TABLE step_up_grants`)

      const response = await write(caller)
      expect(response.status).toBe(503)
      expect(await problemOf(response)).toMatchObject({
        code: 'STEP_UP_UNAVAILABLE',
        scope: 'withdrawal:create',
      })
      expect(response.headers.get('retry-after')).toBe('5')
      expect(calls.write).toBe(0)
    } finally {
      await broken.close()
    }
  })

  it('answers 503 when the database is unreachable, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pool = createPool('postgres://acme:acme@127.0.0.1:1/acme', {
      connectionTimeoutMillis: 500,
    })
    try {
      const caller = await admin()
      setRouteRuntime({ ...runtime, db: createDb(pool) })
      const response = await write(caller)
      expect(response.status).toBe(503)
      expect((await problemOf(response)).code).toBe('SERVICE_UNAVAILABLE')
      expect(calls.write).toBe(0)
      // The client is told to try again. Somebody has to hear why
      const [line] = log.mock.calls.map(([text]) => JSON.parse(String(text)))
      expect(line).toMatchObject({
        event: 'api.unavailable',
        operationId: 'testWrite',
        requestId: response.headers.get('x-request-id'),
      })
    } finally {
      log.mockRestore()
      await pool.end()
    }
  })

  it('with the kill switch on, lets the request through and audits it', async () => {
    setRouteRuntime({ ...runtime, stepUpEnforcement: 'off' })
    const caller = await admin()

    const response = await write(caller, { note: 'bypass-1' })
    expect(response.status).toBe(201)

    const rows = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'auth.step_up.bypassed'),
          eq(auditLog.actorId, caller.session.user.id)
        )
      )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      severity: 'critical',
      entityId: 'testWrite',
      requestId: response.headers.get('x-request-id'),
    })
  })

  it('with the kill switch on, still refuses a credential without a prompt', async () => {
    setRouteRuntime({ ...runtime, stepUpEnforcement: 'off' })
    const caller = await admin({ credentialKind: 'api_key' })
    expect((await write(caller)).status).toBe(400)
  })
})

describe('the grant and the write', () => {
  const grantRow = async (id: string) => {
    const [row] = await t.db
      .select()
      .from(stepUpGrants)
      .where(eq(stepUpGrants.id, id))
    return row
  }

  it('commit together: the grant is spent, the write is there, the answer is stored', async () => {
    const caller = await admin()
    const { id } = await grant(caller, { note: 'together-1' })
    const key = crypto.randomUUID()

    expect((await write(caller, { note: 'together-1' }, { key })).status).toBe(
      201
    )

    expect((await grantRow(id)).consumedAt).toEqual(clock)
    expect(await writesOf('together-1')).toHaveLength(1)
    const [record] = await t.db
      .select()
      .from(idempotencyRecords)
      .where(eq(idempotencyRecords.key, key))
    expect(record).toMatchObject({
      status: 'complete',
      responseStatus: 201,
      namespace: 'testWrite',
      principalId: caller.session.user.id,
    })
  })

  it('roll back together: a failed write does not spend the grant', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const caller = await admin()
    const body = { note: 'rollback-1' }
    const { id } = await grant(caller, body)
    const key = crypto.randomUUID()

    breakNext = true
    expect((await write(caller, body, { key })).status).toBe(500)

    expect((await grantRow(id)).consumedAt).toBeNull()
    expect(await writesOf('rollback-1')).toHaveLength(0)
    expect(
      await t.db
        .select()
        .from(idempotencyRecords)
        .where(eq(idempotencyRecords.key, key))
    ).toHaveLength(0)

    // The same request again, under the same key, needs no new code
    expect((await write(caller, body, { key })).status).toBe(201)
    expect(await writesOf('rollback-1')).toHaveLength(1)
    expect((await grantRow(id)).consumedAt).toEqual(clock)
    error.mockRestore()
  })

  it('one grant, the same thing asked for many times at once: exactly one write', async () => {
    const caller = await admin()
    const body = { note: `race-${crypto.randomUUID()}` }
    const { id } = await grant(caller, body)

    // Each under a key of its own, so each is a request of its own
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => write(caller, body))
    )

    const statuses = responses.map((response) => response.status).sort()
    expect(statuses).toEqual([201, ...Array<number>(11).fill(403)])
    expect(calls.write).toBe(1)
    expect(await writesOf(body.note)).toHaveLength(1)
    expect((await grantRow(id)).consumedAt).toEqual(clock)
  })

  it('one grant, many different requests at once: only the one it is for', async () => {
    const caller = await admin()
    const notes = Array.from(
      { length: 12 },
      (_, i) => `one-of-${i}-${crypto.randomUUID()}`
    )
    const { id } = await grant(caller, { note: notes[7] })

    const responses = await Promise.all(
      notes.map((note) => write(caller, { note }))
    )

    expect(responses.map((response) => response.status)).toEqual(
      notes.map((_, i) => (i === 7 ? 201 : 403))
    )
    expect(calls.write).toBe(1)
    expect((await grantRow(id)).consumedAt).toEqual(clock)
  })

  it('one grant, the same request many times at once: one write, one answer for all', async () => {
    const caller = await admin()
    const key = crypto.randomUUID()
    const body = { note: `same-${key}` }
    await grant(caller, body)

    const responses = await Promise.all(
      Array.from({ length: 12 }, () => write(caller, body, { key }))
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array<number>(12).fill(201)
    )
    expect(
      responses.filter(
        (response) => response.headers.get('idempotent-replayed') === 'true'
      )
    ).toHaveLength(11)
    expect(calls.write).toBe(1)
    expect(await writesOf(body.note)).toHaveLength(1)
  })
})

describe('routes and the database', () => {
  it('serves a public route without a database', async () => {
    setRouteRuntime({ ...runtime, databaseConfigured: false })
    const response = await publicRoute(
      new Request(`${ORIGIN}/api/test/public`),
      noParams
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ signedIn: false })
    expect(response.headers.get('content-type')).toBe('application/json')
  })

  it('answers 503 for a route that needs a database when there is none', async () => {
    setRouteRuntime({ ...runtime, databaseConfigured: false })
    const caller = await admin()
    const response = await write(caller)
    expect(response.status).toBe(503)
    expect((await problemOf(response)).code).toBe('DATABASE_NOT_CONFIGURED')
  })

  it('writes no rate limit row for a route without a limit', async () => {
    await publicRoute(new Request(`${ORIGIN}/api/test/public`), noParams)
    const rows = await t.db
      .select()
      .from(rateLimitBuckets)
      .where(sql`${rateLimitBuckets.key} like 'testPublic:%'`)
    expect(rows).toHaveLength(0)
  })
})

describe('a cron route', () => {
  const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` })

  const callCron = (headers: Record<string, string> = {}) =>
    cronRoute(
      new Request(`${ORIGIN}/api/test/cron`, { method: 'POST', headers }),
      noParams
    )

  const withSecret = () =>
    setRouteRuntime({ ...runtime, cronSecret: CRON_SECRET })

  // Each test starts with the whole quota
  beforeEach(async () => {
    await t.db
      .delete(rateLimitBuckets)
      .where(sql`${rateLimitBuckets.key} like 'testCron%'`)
  })

  it('answers 503 and runs nothing on a deployment without the secret', async () => {
    setRouteRuntime({ ...runtime, cronSecret: undefined })
    for (const headers of [{}, bearer(CRON_SECRET), bearer('undefined')]) {
      const response = await callCron(headers)
      expect(response.status).toBe(503)
      expect((await problemOf(response)).code).toBe('CRON_NOT_CONFIGURED')
    }
    expect(calls.cron).toBe(0)
  })

  it('answers 401 without the secret, and with a wrong one', async () => {
    withSecret()
    for (const headers of [
      {},
      bearer('not-the-secret-at-all'),
      bearer(`${CRON_SECRET}x`),
      { authorization: CRON_SECRET },
      { authorization: `Basic ${CRON_SECRET}` },
    ]) {
      const response = await callCron(headers)
      expect(response.status).toBe(401)
      const problem = await problemOf(response)
      expect(problem.code).toBe('UNAUTHENTICATED')
      expect(JSON.stringify(problem)).not.toContain(CRON_SECRET)
    }
    expect(calls.cron).toBe(0)
  })

  it('runs for a caller with the secret, who has no session', async () => {
    withSecret()
    const response = await callCron(bearer(CRON_SECRET))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ran: true })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(calls.cron).toBe(1)
    expect(cronSaw.session).toBeNull()
  })

  it('does not take a session in place of the secret', async () => {
    withSecret()
    // An admin, signed in. The memory adapter carries the session as a
    // bearer token, so this is also a wrong token in the right header.
    const caller = await admin()
    const response = await cronRoute(
      new Request(`${ORIGIN}/api/test/cron`, {
        method: 'POST',
        headers: caller.headers,
      }),
      noParams
    )
    expect(response.status).toBe(401)
    expect(calls.cron).toBe(0)
  })

  it('has no same-site check: a scheduler is not a browser with a cookie', async () => {
    withSecret()
    const fromElsewhere: Record<string, string>[] = [
      { origin: 'https://scheduler.example.org' },
      { 'sec-fetch-site': 'cross-site' },
    ]
    for (const headers of fromElsewhere) {
      const response = await callCron({ ...bearer(CRON_SECRET), ...headers })
      expect(response.status).toBe(200)
    }
    // And those headers open nothing on their own
    expect((await callCron({ 'sec-fetch-site': 'same-origin' })).status).toBe(
      401
    )
  })

  it('answers a GET the same way, for a scheduler that only sends GET', async () => {
    withSecret()
    const get = (headers: Record<string, string> = {}) =>
      cronGetRoute(
        new Request(`${ORIGIN}/api/test/cron`, { headers }),
        noParams
      )
    expect((await get()).status).toBe(401)
    expect((await get(bearer(CRON_SECRET))).status).toBe(200)
    expect(calls.cron).toBe(1)
  })

  it('counts one limit for every scheduler, and only after the secret', async () => {
    withSecret()
    // Strangers cannot use up the quota
    for (let i = 0; i < 10; i += 1) expect((await callCron()).status).toBe(401)

    const from = (address: string) =>
      callCron({ ...bearer(CRON_SECRET), 'x-forwarded-for': address })
    expect((await from('203.0.113.1')).status).toBe(200)
    expect((await from('203.0.113.2')).status).toBe(200)
    expect((await from('203.0.113.3')).status).toBe(200)

    const limited = await from('203.0.113.4')
    expect(limited.status).toBe(429)
    expect((await problemOf(limited)).code).toBe('RATE_LIMITED')
    expect(calls.cron).toBe(3)

    const rows = await t.db
      .select()
      .from(rateLimitBuckets)
      .where(sql`${rateLimitBuckets.key} like 'testCron:%'`)
    expect(rows.map((row) => row.key)).toEqual(['testCron:cron'])
  })

  it('hands the handler the pool, not a transaction, and audits as the system', async () => {
    withSecret()
    const response = await callCron(bearer(CRON_SECRET))
    expect(response.status).toBe(200)
    // Background work opens transactions of its own
    expect(cronSaw.db).toBe(t.db)

    const rows = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityType, 'outbox_event'),
          eq(auditLog.requestId, response.headers.get('x-request-id')!)
        )
      )
    expect(rows).toEqual([
      expect.objectContaining({
        actorType: 'system',
        actorId: null,
        trigger: 'schedule',
      }),
    ])
  })

  it('answers 503 when the deployment has no database', async () => {
    setRouteRuntime({
      ...runtime,
      cronSecret: CRON_SECRET,
      databaseConfigured: false,
    })
    const response = await callCron(bearer(CRON_SECRET))
    expect(response.status).toBe(503)
    expect((await problemOf(response)).code).toBe('DATABASE_NOT_CONFIGURED')
    expect(calls.cron).toBe(0)
  })

  it('cannot ask for a permission, step-up or a key', () => {
    expect(() =>
      defineContract({ ...cronContract, permission: 'ops:users:read' })
    ).toThrow(ContractError)
    expect(() =>
      defineContract({ ...cronContract, stepUp: 'security:change' })
    ).toThrow(ContractError)
    expect(() => defineContract({ ...cronContract, idempotent: true })).toThrow(
      ContractError
    )
  })
})

describe('a replay and the record it points at', () => {
  const send = (caller: Caller, key: string) => {
    const headers = new Headers(caller.headers)
    headers.set('content-type', 'application/json')
    headers.set(IDEMPOTENCY_KEY_HEADER, key)
    return parcelRoute(
      new Request(`${ORIGIN}/api/test/parcels`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ label: 'fragile' }),
      }),
      noParams
    )
  }

  it('gives the stored answer again while the record is still good', async () => {
    const caller = await admin()
    const key = crypto.randomUUID()

    const first = await send(caller, key)
    const again = await send(caller, key)

    expect(first.status).toBe(201)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    expect(calls.parcel).toBe(1)
  })

  it.each(['failed', 'cancelled'])(
    'answers 409 instead of an old success once the record has %s',
    async (status) => {
      const caller = await admin()
      const key = crypto.randomUUID()
      const { id } = (await (await send(caller, key)).json()) as { id: string }

      await t.db.execute(
        sql`UPDATE test_parcels SET status = ${status} WHERE id = ${id}`
      )

      // Every later try gets the same refusal, and the work never runs again
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const replay = await send(caller, key)
        expect(replay.status).toBe(409)
        expect((await problemOf(replay)).code).toBe(
          'IDEMPOTENCY_RESOURCE_CLOSED'
        )
      }
      expect(calls.parcel).toBe(1)
    }
  )

  it('cannot be defined without its check', () => {
    // @ts-expect-error a contract with a resource needs isResourceClosed
    expect(() => defineRoute(parcelContract)).toThrow(ContractError)
  })

  it('has to return the record it made', async () => {
    const forgetful = defineRoute(parcelContract, {
      isResourceClosed: async () => false,
      // @ts-expect-error the handler of a resource route returns the resource
    })(async () => ({ status: 201, body: { id: 'none' } }))

    const caller = await admin()
    const headers = new Headers(caller.headers)
    headers.set('content-type', 'application/json')
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
    const response = await forgetful(
      new Request(`${ORIGIN}/api/test/parcels`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ label: 'fragile' }),
      }),
      noParams
    )

    // A bug in the route, so a 500, and nothing is stored
    expect(response.status).toBe(500)
  })
})

describe('a write that waits for a lock', () => {
  const pushParcel = defineRoute(
    defineContract({
      operationId: 'testPushParcel',
      method: 'POST',
      path: '/api/test/parcels/push',
      tag: 'Test',
      summary: 'Changes a parcel',
      description: 'Changes the one parcel there is.',
      auth: 'session',
      request: {},
      responses: { 200: { description: 'Done', body: z.object({}) } },
      permission: null,
      stepUp: null,
      idempotent: false,
      rateLimit: null,
      resource: null,
    })
  )(async ({ db }) => {
    await db.execute(
      sql`UPDATE test_parcels SET status = 'pushed' WHERE id = 'busy'`
    )
    return { status: 200, body: {} }
  })

  it('gives up after a few seconds, says that nothing was done, and leaves its connection to others', async () => {
    const caller = memory.signIn(memory.addUser().id)
    await t.db.execute(
      sql`INSERT INTO test_parcels VALUES ('busy', 'new') ON CONFLICT DO NOTHING`
    )
    let letGo = () => {}
    const held = new Promise<void>((resolve) => (letGo = resolve))
    let isHeld = () => {}
    const locked = new Promise<void>((resolve) => (isHeld = resolve))
    const holder = withTx(t.db, async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM test_parcels WHERE id = 'busy' FOR UPDATE`
      )
      isHeld()
      await held
    })
    await locked

    const started = Date.now()
    const response = await pushParcel(
      new Request(`${ORIGIN}/api/test/parcels/push`, {
        method: 'POST',
        headers: caller.headers,
      }),
      noParams
    )
    const waited = Date.now() - started
    letGo()
    await holder

    expect(response.status).toBe(409)
    expect(response.headers.get('retry-after')).toBe('2')
    expect((await problemOf(response)).code).toBe('RECORD_BUSY')
    expect(waited).toBeGreaterThan(REQUEST_LOCK_WAIT_MS - 200)
    expect(waited).toBeLessThan(REQUEST_LOCK_WAIT_MS + 2_000)
  })
})
