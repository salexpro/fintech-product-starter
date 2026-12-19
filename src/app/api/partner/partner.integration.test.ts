import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Role } from '~domain/authz/roles'
import type { StepUpScope } from '~domain/step-up/policy'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { issueGrant } from '~server/auth/step-up-grants'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import {
  apiKeys,
  apiKeyUses,
  auditLog,
  idempotencyRecords,
  transfers,
  webhookDeliveries,
  webhookEndpoints,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { sealSecret } from '~server/integrations/secret-box'
import type { SendResult, WebhookMessage } from '~server/integrations/send'
import { verifyWebhook } from '~server/integrations/signature'
import { createDeposit } from '~server/transfers/create'
import { failTransfer, lockTransfer } from '~server/transfers/moves'
import { runBackgroundWork } from '~server/work'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'

import { POST as revokeApiKey } from '../ops/v1/api-keys/[keyId]/revoke/route'
import { POST as rotateApiKey } from '../ops/v1/api-keys/[keyId]/rotate/route'
import { GET as getApiKey } from '../ops/v1/api-keys/[keyId]/route'
import { POST as createApiKey } from '../ops/v1/api-keys/route'
import { POST as sendWebhookAgain } from '../ops/v1/webhook-deliveries/[deliveryId]/send-again/route'
import { GET as getWebhookDelivery } from '../ops/v1/webhook-deliveries/[deliveryId]/route'
import { GET as listWebhookDeliveries } from '../ops/v1/webhooks/[endpointId]/deliveries/route'
import { POST as rotateWebhookSecret } from '../ops/v1/webhooks/[endpointId]/rotate-secret/route'
import { GET as getWebhookEndpoint } from '../ops/v1/webhooks/[endpointId]/route'
import { POST as setWebhookEndpointStatus } from '../ops/v1/webhooks/[endpointId]/status/route'
import { POST as createWebhookEndpoint } from '../ops/v1/webhooks/route'
import { GET as listPartnerEvents } from './v1/events/route'
import { GET as getPartnerTransfer } from './v1/transfers/[transferId]/route'
import { GET as listPartnerTransfers } from './v1/transfers/route'

// Keys, endpoints and the partner API through their routes, on a real
// database: what an admin makes in the console, and what another
// system then reads with it.

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const calls: WebhookMessage[] = []
let answer: SendResult = {
  outcome: 'http_status',
  statusCode: 500,
  durationMs: 3,
}
vi.mock('~server/integrations/send', () => ({
  sendWebhook: async (message: WebhookMessage) => {
    calls.push(message)
    return answer
  },
}))

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-04-01T09:00:00.000Z')

beforeAll(async () => {
  t = await createTestDb({ poolMax: 12 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

interface Person {
  id: string
  cookie: string
}

async function person(roles: Role[]): Promise<Person> {
  const user = await createTestUser(testAuth, t, {
    totpSecret: `partner-${crypto.randomUUID()}`,
  })
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
  )
  return { id: user.id, cookie: await signIn(testAuth, user) }
}

async function grant(who: Person, scope: StepUpScope) {
  const session = await testAuth.adapter.getSession(
    new Headers({ cookie: who.cookie })
  )
  await issueGrant(t.db, {
    userId: who.id,
    sessionId: session!.id,
    scope,
    evidence: {
      method: 'totp',
      verifiedAt: clock,
      reference: crypto.randomUUID(),
    },
    now: clock,
  })
}

function call(
  handler: Handler,
  path: string,
  options: {
    method?: string
    cookie?: string
    bearer?: string
    body?: unknown
    key?: string
    params?: Record<string, string>
  } = {}
) {
  const headers = new Headers({ origin: TEST_ORIGIN })
  if (options.cookie) headers.set('cookie', options.cookie)
  if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`)
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handler(
    new Request(`${TEST_ORIGIN}${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

let admin: Person

beforeAll(async () => {
  admin = await person(['ops_admin'])
  await grant(admin, 'api_key:create')
  await grant(admin, 'api_key:rotate')
  await grant(admin, 'webhook:manage')
})

async function makeKey(scopes: string[], expiresInDays: number | null = 30) {
  // The clock moves in these tests, so the grant is made at its time
  await grant(admin, 'api_key:create')
  const key = crypto.randomUUID()
  const response = await call(createApiKey, '/api/ops/v1/api-keys', {
    cookie: admin.cookie,
    body: { name: 'Accounting', scopes, expiresInDays },
    key,
  })
  expect(response.status).toBe(201)
  const body = (await response.json()) as {
    key: { id: string; prefix: string; version: number }
    secret: string
  }
  return { ...body, idempotencyKey: key }
}

const transfersWith = (secret: string, query = '') =>
  call(listPartnerTransfers, `/api/partner/v1/transfers${query}`, {
    bearer: secret,
  })

describe('an API key', () => {
  it('is shown once, kept as a hash, and audited without its secret', async () => {
    const made = await makeKey(['transfers:read'])
    expect(made.secret).toMatch(/^ak_[a-z0-9]{12}_[A-Za-z0-9_-]{43}$/)
    expect(made.secret.startsWith(`${made.key.prefix}_`)).toBe(true)

    // The same request again gets the key, and no secret
    const again = await call(createApiKey, '/api/ops/v1/api-keys', {
      cookie: admin.cookie,
      body: {
        name: 'Accounting',
        scopes: ['transfers:read'],
        expiresInDays: 30,
      },
      key: made.idempotencyKey,
    })
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toMatchObject({
      key: { id: made.key.id },
      secret: null,
    })

    // Nowhere in the database, in any form a person could use
    const secretPart = made.secret.slice(made.key.prefix.length + 1)
    for (const table of ['api_keys', 'audit_log', 'idempotency_records']) {
      const { rows } = await t.db.execute<{ text: string }>(
        sql`select string_agg(t::text, ' ') as text from ${sql.identifier(table)} t`
      )
      expect(rows[0].text ?? '', table).not.toContain(secretPart)
    }
    const [row] = await t.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.id, made.key.id))
    expect(row.secretHash).toMatch(/^[0-9a-f]{64}$/)
    const [audited] = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, made.key.id))
    expect(audited).toMatchObject({
      action: 'integrations.api_key.created',
      severity: 'high',
    })
    expect(await t.db.select().from(idempotencyRecords)).not.toHaveLength(0)
  })

  it('opens the partner API, and writes when it was last used', async () => {
    const made = await makeKey(['transfers:read'])
    const response = await transfersWith(made.secret)
    expect(response.status).toBe(200)
    const [use] = await t.db
      .select()
      .from(apiKeyUses)
      .where(eq(apiKeyUses.keyId, made.key.id))
    expect(use.lastUsedAt).toEqual(clock)
  })

  it.each([
    ['no key', undefined],
    ['a key of another shape', 'not-a-key'],
    ['a prefix nobody has', `ak_${'z'.repeat(12)}_${'a'.repeat(43)}`],
  ])('refuses %s with 401', async (_, bearer) => {
    const response = await call(
      listPartnerTransfers,
      '/api/partner/v1/transfers',
      {
        bearer,
      }
    )
    expect(response.status).toBe(401)
    expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
  })

  it('refuses the right prefix with a wrong secret, in the same words', async () => {
    const made = await makeKey(['transfers:read'])
    const wrong = `${made.key.prefix}_${'a'.repeat(43)}`
    const response = await transfersWith(wrong)
    expect(response.status).toBe(401)
    const unknown = await transfersWith(
      `ak_${'z'.repeat(12)}_${'a'.repeat(43)}`
    )
    expect((await problemOf(response)).detail).toBe(
      (await problemOf(unknown)).detail
    )
  })

  it('opens nothing it has no scope for', async () => {
    const made = await makeKey(['transfers:read'])
    const response = await call(listPartnerEvents, '/api/partner/v1/events', {
      bearer: made.secret,
    })
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
  })

  it('stops at once when revoked, with no step-up', async () => {
    const made = await makeKey(['transfers:read'])
    const revoked = await call(
      revokeApiKey,
      `/api/ops/v1/api-keys/${made.key.id}/revoke`,
      {
        cookie: (await person(['ops_admin'])).cookie,
        params: { keyId: made.key.id },
        body: { expectedVersion: made.key.version },
      }
    )
    expect(revoked.status).toBe(200)
    expect(await revoked.json()).toMatchObject({ state: 'revoked' })
    expect((await transfersWith(made.secret)).status).toBe(401)
  })

  it('stops when it expires', async () => {
    const made = await makeKey(['transfers:read'], 30)
    clock = new Date(clock.getTime() + 31 * 24 * 60 * 60_000)
    expect((await transfersWith(made.secret)).status).toBe(401)
  })

  it('keeps the old secret for the overlap chosen, and no longer', async () => {
    const made = await makeKey(['transfers:read'])
    const rotate = async (overlap: string, version: number) => {
      const response = await call(
        rotateApiKey,
        `/api/ops/v1/api-keys/${made.key.id}/rotate`,
        {
          cookie: admin.cookie,
          params: { keyId: made.key.id },
          body: { expectedVersion: version, overlap },
        }
      )
      expect(response.status).toBe(200)
      return (await response.json()) as {
        key: { version: number; previousValidUntil: string | null }
        secret: string
      }
    }
    await grant(admin, 'api_key:rotate')
    const first = await rotate('1h', made.key.version)
    expect(first.secret).not.toBe(made.secret)
    expect(first.key.previousValidUntil).not.toBeNull()
    expect((await transfersWith(made.secret)).status).toBe(200)
    expect((await transfersWith(first.secret)).status).toBe(200)

    clock = new Date(clock.getTime() + 61 * 60_000)
    expect((await transfersWith(made.secret)).status).toBe(401)
    expect((await transfersWith(first.secret)).status).toBe(200)

    // None: the secret before stops now
    await grant(admin, 'api_key:rotate')
    const second = await rotate('none', first.key.version)
    expect((await transfersWith(first.secret)).status).toBe(401)
    expect((await transfersWith(second.secret)).status).toBe(200)
  })

  it('asks for a code before it is made, and never shows a secret on a read', async () => {
    const other = await person(['ops_admin'])
    const response = await call(createApiKey, '/api/ops/v1/api-keys', {
      cookie: other.cookie,
      body: { name: 'Data', scopes: ['events:read'], expiresInDays: null },
    })
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('STEP_UP_REQUIRED')

    const made = await makeKey(['events:read'])
    const read = await call(getApiKey, `/api/ops/v1/api-keys/${made.key.id}`, {
      cookie: other.cookie,
      params: { keyId: made.key.id },
    })
    const text = await read.text()
    expect(read.status).toBe(200)
    expect(text).not.toContain(made.secret.slice(made.key.prefix.length + 1))
    expect(text).not.toContain('secretHash')
  })

  it('is limited per key', async () => {
    const one = await makeKey(['transfers:read'])
    const two = await makeKey(['transfers:read'])
    let last = 200
    for (let i = 0; i < 121 && last === 200; i += 1) {
      last = (await transfersWith(one.secret)).status
    }
    expect(last).toBe(429)
    // Another key is counted apart
    expect((await transfersWith(two.secret)).status).toBe(200)
    clock = new Date(clock.getTime() + 61_000)
  })
})

describe('a transfer, as the partner API shows it', () => {
  it('is the customer-safe view: a hold is in review and nothing more', async () => {
    const key = await makeKey(['transfers:read'])
    const hold = await openTestHold(t)
    // The hold's subject as a transfer row of its own: a withdrawal held
    const customer = await createTestCustomer(t)
    const [held] = await t.db
      .insert(transfers)
      .values({
        id: hold.subjectId,
        kind: 'withdrawal',
        rail: 'bank',
        asset: 'USD',
        amount: 12_000_00n,
        customerId: customer.id,
        state: 'held',
        holdId: hold.id,
        fundingSourceId: 'fs_demo_checking',
        createdAt: clock,
      })
      .returning()
    const response = await call(
      getPartnerTransfer,
      `/api/partner/v1/transfers/${held.id}`,
      { bearer: key.secret, params: { transferId: held.id } }
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Object.keys(body).sort()).toEqual(
      [
        'amount',
        'completedAt',
        'createdAt',
        'currency',
        'customerId',
        'failureCode',
        'final',
        'id',
        'kind',
        'rail',
        'state',
      ].sort()
    )
    expect(body).toMatchObject({ state: 'in_review', amount: '12000.00' })
    const text = JSON.stringify(body).toLowerCase()
    for (const word of ['hold', 'screen', 'held', hold.id, 'fs_demo']) {
      expect(text).not.toContain(word.toLowerCase())
    }

    // Rejected after the hold: a failure like any other
    await t.db
      .update(transfers)
      .set({
        state: 'rejected',
        failureReason: TRANSFER_REASONS.screening_rejected,
        completedAt: clock,
      })
      .where(eq(transfers.id, held.id))
    const rejected = await (
      await call(getPartnerTransfer, `/api/partner/v1/transfers/${held.id}`, {
        bearer: key.secret,
        params: { transferId: held.id },
      })
    ).json()
    expect(rejected).toMatchObject({
      state: 'failed',
      failureCode: 'NOT_COMPLETED',
    })
    expect(JSON.stringify(rejected)).not.toMatch(/SCREENING|REJECT/i)
  })

  it('answers 404 for an id that names no transfer', async () => {
    const key = await makeKey(['transfers:read'])
    const id = crypto.randomUUID()
    const response = await call(
      getPartnerTransfer,
      `/api/partner/v1/transfers/${id}`,
      { bearer: key.secret, params: { transferId: id } }
    )
    expect(response.status).toBe(404)
  })
})

async function failedDeposit() {
  const customer = await createTestCustomer(t)
  return withTx(t.db, async (tx) => {
    const { transfer } = await createDeposit(tx, {
      customerId: customer.id,
      amount: 10_00n,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'system' },
      trigger: 'system',
      now: clock,
    })
    const locked = await lockTransfer(tx, transfer.id)
    return failTransfer(tx, locked!, {
      to: 'failed',
      reason: TRANSFER_REASONS.provider_failed,
      now: clock,
    })
  })
}

const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => clock,
  })

describe('catching up by events', () => {
  it('reads every event once, in order, with a cursor kept between runs', async () => {
    const key = await makeKey(['events:read'])
    const read = async (after?: string, limit = 2) => {
      const query = new URLSearchParams({ limit: String(limit) })
      if (after) query.set('after', after)
      const response = await call(
        listPartnerEvents,
        `/api/partner/v1/events?${query}`,
        { bearer: key.secret }
      )
      expect(response.status).toBe(200)
      return (await response.json()) as {
        events: { id: string; data: { transferId: string } }[]
        nextCursor: string | null
        hasMore: boolean
      }
    }
    const start = await read(undefined, 100)
    const ids = new Set(start.events.map((event) => event.id))

    const made = [
      await failedDeposit(),
      await failedDeposit(),
      await failedDeposit(),
    ]
    await work()
    const seen: string[] = []
    let cursor = start.nextCursor ?? undefined
    for (;;) {
      const page = await read(cursor)
      seen.push(...page.events.map((event) => event.data.transferId))
      cursor = page.nextCursor ?? cursor
      if (!page.hasMore) break
    }
    expect(seen).toEqual(made.map((transfer) => transfer.id))

    // Nothing new: the same cursor comes back, for the next run
    const quiet = await read(cursor)
    expect(quiet).toEqual({ events: [], nextCursor: cursor, hasMore: false })
    expect(ids.size).toBe(start.events.length)
  })

  it('refuses a cursor it did not write', async () => {
    const key = await makeKey(['events:read'])
    const response = await call(
      listPartnerEvents,
      '/api/partner/v1/events?after=bm90LWEtY3Vyc29y',
      { bearer: key.secret }
    )
    expect(response.status).toBe(422)
  })
})

describe('a webhook endpoint', () => {
  it('shows its secret once, and its deliveries can be sent again', async () => {
    await grant(admin, 'webhook:manage')
    const made = await call(createWebhookEndpoint, '/api/ops/v1/webhooks', {
      cookie: admin.cookie,
      body: {
        url: 'https://hooks.example.org/in',
        eventTypes: ['transfer.failed'],
      },
    })
    expect(made.status).toBe(201)
    const { endpoint, secret } = (await made.json()) as {
      endpoint: { id: string }
      secret: string
    }
    expect(secret).toMatch(/^whsec_/)
    const [row] = await t.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, endpoint.id))
    expect(row.secretBox).not.toContain(secret.slice(6))

    calls.length = 0
    answer = { outcome: 'http_status', statusCode: 500, durationMs: 3 }
    await failedDeposit()
    await work()
    expect(calls).toHaveLength(1)
    // Give up on it quickly, for the test
    const [delivery] = await t.db
      .update(webhookDeliveries)
      .set({ state: 'failed', nextAttemptAt: null, finishedAt: clock })
      .where(eq(webhookDeliveries.endpointId, endpoint.id))
      .returning()

    const listed = await call(
      listWebhookDeliveries,
      `/api/ops/v1/webhooks/${endpoint.id}/deliveries?state=failed`,
      { cookie: admin.cookie, params: { endpointId: endpoint.id } }
    )
    expect(await listed.json()).toMatchObject({
      deliveries: [
        {
          id: delivery.id,
          state: 'failed',
          lastAttempt: { outcome: 'http_status', statusCode: 500 },
        },
      ],
    })

    // An auditor reads it and may not send it
    const auditor = await person(['auditor'])
    const read = await call(
      getWebhookDelivery,
      `/api/ops/v1/webhook-deliveries/${delivery.id}`,
      { cookie: auditor.cookie, params: { deliveryId: delivery.id } }
    )
    expect(await read.json()).toMatchObject({
      actions: {
        sendAgain: {
          allowed: false,
          reason: 'INTEGRATIONS_MANAGE_NOT_PERMITTED',
        },
      },
      attempts: [{ outcome: 'http_status', statusCode: 500 }],
      sink: null,
      // A path or a query can hold a token: the URL without them
      endpoint: { url: 'https://hooks.example.org/…' },
    })
    const urlAs = async (who: Person) => {
      const response = await call(
        getWebhookEndpoint,
        `/api/ops/v1/webhooks/${endpoint.id}`,
        { cookie: who.cookie, params: { endpointId: endpoint.id } }
      )
      return ((await response.json()) as { url: string }).url
    }
    expect(await urlAs(auditor)).toBe('https://hooks.example.org/…')
    expect(await urlAs(admin)).toBe('https://hooks.example.org/in')

    answer = { outcome: 'delivered', statusCode: 200, durationMs: 4 }
    const again = await call(
      sendWebhookAgain,
      `/api/ops/v1/webhook-deliveries/${delivery.id}/send-again`,
      {
        cookie: admin.cookie,
        params: { deliveryId: delivery.id },
        body: { expectedVersion: delivery.version },
      }
    )
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ state: 'waiting', tries: 0 })
    await work()
    const [after] = await t.db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, delivery.id))
    expect(after).toMatchObject({ state: 'delivered', tries: 1 })
    expect(calls.map((c) => c.headers['webhook-id'])).toEqual([
      calls[0].headers['webhook-id'],
      calls[0].headers['webhook-id'],
    ])

    // A stale copy is refused, and a waiting one cannot be sent again
    const stale = await call(
      sendWebhookAgain,
      `/api/ops/v1/webhook-deliveries/${delivery.id}/send-again`,
      {
        cookie: admin.cookie,
        params: { deliveryId: delivery.id },
        body: { expectedVersion: delivery.version },
      }
    )
    expect((await problemOf(stale)).code).toBe('STALE_RECORD')
  })

  it('takes a new secret after AUTH_SECRET changed, with no overlap for the old', async () => {
    const url = 'https://hooks.example.org/after-a-new-auth-secret'
    await grant(admin, 'webhook:manage')
    const made = await call(createWebhookEndpoint, '/api/ops/v1/webhooks', {
      cookie: admin.cookie,
      body: { url, eventTypes: ['transfer.failed'] },
    })
    const { endpoint } = (await made.json()) as { endpoint: { id: string } }
    // Sealed before AUTH_SECRET was replaced: it no longer opens
    const [replaced] = await t.db
      .update(webhookEndpoints)
      .set({
        secretBox: sealSecret('whsec_old', endpoint.id, 'an earlier root'),
      })
      .where(eq(webhookEndpoints.id, endpoint.id))
      .returning()

    await grant(admin, 'webhook:manage')
    const rotated = await call(
      rotateWebhookSecret,
      `/api/ops/v1/webhooks/${endpoint.id}/rotate-secret`,
      {
        cookie: admin.cookie,
        params: { endpointId: endpoint.id },
        body: { expectedVersion: replaced.version, overlap: '24h' },
      }
    )
    expect(rotated.status).toBe(200)
    const { endpoint: after, secret } = (await rotated.json()) as {
      endpoint: { previousSecretUntil: string | null }
      secret: string
    }
    expect(after.previousSecretUntil).toBeNull()
    const [row] = await t.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, endpoint.id))
    expect(row).toMatchObject({
      previousSecretBox: null,
      previousSecretUntil: null,
    })

    calls.length = 0
    answer = { outcome: 'delivered', statusCode: 200, durationMs: 4 }
    await failedDeposit()
    await work()
    const sent = calls.filter((message) => message.url === url)
    expect(sent).toHaveLength(1)
    expect(sent[0].headers['webhook-signature'].split(' ')).toHaveLength(1)
    expect(
      verifyWebhook({
        secret,
        headers: sent[0].headers,
        body: sent[0].body,
        now: clock,
      })
    ).toBe(true)
  })

  it('says why a paused endpoint cannot be resumed while ten are active, and refuses it', async () => {
    const [paused] = await t.db
      .insert(webhookEndpoints)
      .values({
        url: 'https://hooks.example.org/waiting-for-room',
        eventTypes: ['transfer.settled'],
        secretBox: 'v1.unused',
        status: 'paused',
        createdBy: admin.id,
      })
      .returning()
    const [{ active }] = await t.db
      .select({ active: sql<number>`count(*)::int` })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.status, 'active'))
    const filler = await t.db
      .insert(webhookEndpoints)
      .values(
        Array.from({ length: Math.max(0, 10 - active) }, (_, i) => ({
          url: `https://hooks.example.org/filler-${i}`,
          eventTypes: ['transfer.settled' as const],
          secretBox: 'v1.unused',
          createdBy: admin.id,
        }))
      )
      .returning({ id: webhookEndpoints.id })

    try {
      const read = await call(
        getWebhookEndpoint,
        `/api/ops/v1/webhooks/${paused.id}`,
        { cookie: admin.cookie, params: { endpointId: paused.id } }
      )
      expect(await read.json()).toMatchObject({
        actions: {
          resume: {
            allowed: false,
            reason: 'WEBHOOK_ENDPOINT_LIMIT',
            message:
              '10 endpoints are active, the most there can be. Pause one first.',
          },
          pause: { allowed: false, reason: 'WEBHOOK_ENDPOINT_PAUSED' },
        },
      })

      const resumed = await call(
        setWebhookEndpointStatus,
        `/api/ops/v1/webhooks/${paused.id}/status`,
        {
          cookie: admin.cookie,
          params: { endpointId: paused.id },
          body: { expectedVersion: paused.version, status: 'active' },
        }
      )
      expect(resumed.status).toBe(409)
      expect((await problemOf(resumed)).code).toBe('WEBHOOK_ENDPOINT_LIMIT')
    } finally {
      // Room again for the tests after this one
      await t.db
        .update(webhookEndpoints)
        .set({ status: 'paused' })
        .where(
          inArray(
            webhookEndpoints.id,
            filler.map((row) => row.id)
          )
        )
    }
  })

  it("hides a delivery about the viewer's own transfer", async () => {
    const staff = await person(['ops_admin', 'customer'])
    const own = await customerOfUser(t.db, staff.id)
    const [endpoint] = await t.db.select().from(webhookEndpoints).limit(1)
    const transfer = await withTx(t.db, async (tx) => {
      const { transfer: made } = await createDeposit(tx, {
        customerId: own!.id,
        amount: 10_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: { type: 'system' },
        trigger: 'system',
        now: clock,
      })
      const locked = await lockTransfer(tx, made.id)
      return failTransfer(tx, locked!, {
        to: 'failed',
        reason: TRANSFER_REASONS.provider_failed,
        now: clock,
      })
    })
    await work()
    const [delivery] = await t.db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(
        sql`${webhookDeliveries.eventId} in (select id from integration_events where transfer_id = ${transfer.id})`
      )
      .limit(1)
    const read = await call(
      getWebhookDelivery,
      `/api/ops/v1/webhook-deliveries/${delivery.id}`,
      { cookie: staff.cookie, params: { deliveryId: delivery.id } }
    )
    expect(read.status).toBe(404)
    const listed = await call(
      listWebhookDeliveries,
      `/api/ops/v1/webhooks/${endpoint.id}/deliveries`,
      { cookie: staff.cookie, params: { endpointId: endpoint.id } }
    )
    const ids = (
      (await listed.json()) as { deliveries: { id: string }[] }
    ).deliveries.map((d) => d.id)
    expect(ids).not.toContain(delivery.id)
  })
})
