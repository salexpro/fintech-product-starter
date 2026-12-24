import 'server-only'

import { randomUUID } from 'node:crypto'

import { and, count, desc, eq, inArray, sql } from 'drizzle-orm'

import {
  API_KEY_SCOPES,
  apiKeyExpiryFrom,
  apiKeyStateOf,
  overlapEnd,
  type ApiKeyLifetime,
  type ApiKeyScope,
  type SecretOverlap,
} from '~domain/integrations/api-keys'
import {
  apiKeyGate,
  endpointLimitMessage,
  INTEGRATION_ERROR_CODES,
  webhookDeliveryGate,
  webhookEndpointGate,
  type IntegrationGateReason,
} from '~domain/integrations/gate'
import {
  checkWebhookUrl,
  maskedWebhookUrl,
} from '~domain/integrations/webhook-url'
import {
  deliveryEvent,
  MAX_ACTIVE_WEBHOOK_ENDPOINTS,
  MAX_WEBHOOK_TRIES,
  WEBHOOK_EVENT_TYPES,
  type WebhookDeliveryState,
  type WebhookEndpointStatus,
  type WebhookEventType,
} from '~domain/integrations/webhooks'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import {
  apiKeys,
  apiKeyUses,
  demoWebhookReceipts,
  integrationEvents,
  webhookAttempts,
  webhookDeliveries,
  webhookEndpoints,
} from '~server/db/schema'
import {
  journeyCheckOf,
  otherTourProblem,
  recordJourney,
} from '~server/demo/journeys'
import { demoMode } from '~server/demo/mode'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import {
  invalidCursor,
  recordOr404,
  type OpsViewer,
} from '~server/orders/ops-shared'
import { append } from '~server/outbox/append'
import { namesOf } from '~server/outbox/ops-shared'

import { hashApiKeySecret, newApiKey } from './api-keys'
import { openSecretOrNull, sealSecret } from './secret-box'
import { newWebhookSecret } from './signature'

/**
 * The integrations screens of the ops console, for the routes under
 * /api/ops/v1/api-keys, /webhooks and /webhook-deliveries. Every write
 * locks its row, compares the version the person looked at, asks the
 * gate with the roles read again in its transaction, and writes an
 * audit row with no secret in it.
 */

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(answer: {
  reason: IntegrationGateReason
  message: string
}): ApiProblem {
  switch (answer.reason) {
    case 'INTEGRATIONS_MANAGE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
    default:
      return new ApiProblem({
        status: 409,
        code: answer.reason,
        detail: answer.message,
      })
  }
}

/** The person's permissions, read again in the transaction of a write. */
async function freshViewer(tx: Tx, viewer: OpsViewer): Promise<OpsViewer> {
  const { permissions } = await accessOf(tx, viewer.id)
  return { ...viewer, permissions }
}

const iso = (at: Date | null) => at?.toISOString() ?? null

interface WriteContext {
  viewer: OpsViewer
  auth: AuthAdapter
  now: Date
  requestId: string
  request: Request
}

// API keys

type KeyRow = typeof apiKeys.$inferSelect

/**
 * The keys as the console shows them, without their gate. A new key
 * is answered this way: the browser that made it holds its journey, so
 * there is nothing for the gate to say that the next read will not.
 */
async function keyFacts(
  db: Executor,
  rows: readonly KeyRow[],
  input: { auth: AuthAdapter; now: Date }
) {
  const ids = rows.map((row) => row.id)
  const uses =
    ids.length === 0
      ? []
      : await db.select().from(apiKeyUses).where(inArray(apiKeyUses.keyId, ids))
  const lastUsed = new Map(uses.map((use) => [use.keyId, use.lastUsedAt]))
  const names = await namesOf(
    db,
    input.auth,
    rows.map((row) => row.createdBy)
  )
  return rows.map((row) => {
    const state = apiKeyStateOf(row, input.now)
    const overlapOpen =
      row.previousValidUntil !== null &&
      row.previousValidUntil.getTime() > input.now.getTime()
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      state,
      createdBy: {
        id: row.createdBy,
        name: names.get(row.createdBy) ?? null,
      },
      createdAt: row.createdAt.toISOString(),
      expiresAt: iso(row.expiresAt),
      revokedAt: iso(row.revokedAt),
      lastUsedAt: iso(lastUsed.get(row.id) ?? null),
      previousValidUntil:
        overlapOpen && state === 'active' ? iso(row.previousValidUntil) : null,
      version: row.version,
    }
  })
}

/** The keys with what the viewer may do with each. */
async function keyViews(
  db: Executor,
  rows: readonly KeyRow[],
  input: { viewer: OpsViewer; auth: AuthAdapter; now: Date }
) {
  const facts = await keyFacts(db, rows, input)
  return Promise.all(
    facts.map(async (key) => ({
      ...key,
      actions: apiKeyGate({
        state: key.state,
        permissions: input.viewer.permissions,
        journey: await journeyCheckOf(db, input.viewer.journey, {
          type: 'api_key',
          id: key.id,
        }),
      }),
    }))
  )
}

const KEYS = 'ops-api-keys'

export async function listApiKeys(
  db: Executor,
  input: {
    cursor?: string
    limit: number
    viewer: OpsViewer
    auth: AuthAdapter
    now: Date
  }
) {
  const cursor = input.cursor ? decodeCursor(input.cursor, KEYS) : null
  if (input.cursor && !cursor) throw invalidCursor()
  const rows = await db
    .select()
    .from(apiKeys)
    .where(
      cursor
        ? sql`(${apiKeys.createdAt}, ${apiKeys.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
        : undefined
    )
    .orderBy(...newestFirst(apiKeys.createdAt, apiKeys.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    keys: await keyViews(db, page, input),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCursor({ at: last.createdAt, id: last.id }, KEYS)
        : null,
  }
}

export async function getApiKey(
  db: Executor,
  input: { keyId: string; viewer: OpsViewer; auth: AuthAdapter; now: Date }
) {
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.id, input.keyId))
  const [view] = await keyViews(
    db,
    [recordOr404(row ?? null, 'API key')],
    input
  )
  return {
    ...view,
    auditTrail: await auditTrail(db, {
      targetType: 'api_key',
      targetId: row.id,
      permissions: input.viewer.permissions,
      auth: input.auth,
    }),
  }
}

/** The scopes in the order of the policy, each once. */
const inOrder = (scopes: readonly ApiKeyScope[]) =>
  API_KEY_SCOPES.filter((scope) => scopes.includes(scope))

async function lockKey(tx: Tx, keyId: string) {
  const [row] = await tx
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.id, keyId))
    .for('update')
  return recordOr404(row ?? null, 'API key')
}

/**
 * Makes a key. The secret is in the answer and nowhere else: the row
 * keeps its hash, the audit row its prefix.
 */
export async function createApiKey(
  tx: Tx,
  input: WriteContext & {
    name: string
    scopes: readonly ApiKeyScope[]
    expiresInDays: ApiKeyLifetime | null
    idempotencyKey: string | null
  }
) {
  const key = newApiKey()
  const [row] = await tx
    .insert(apiKeys)
    .values({
      name: input.name.trim(),
      prefix: key.prefix,
      secretHash: hashApiKeySecret(key.secret),
      scopes: inOrder(input.scopes),
      createdBy: input.viewer.id,
      createdAt: input.now,
      expiresAt: apiKeyExpiryFrom(input.expiresInDays, input.now),
      idempotencyKey: input.idempotencyKey,
    })
    .returning()
  // In the demo the key belongs to the tour of the browser that made it
  if (demoMode()) {
    await recordJourney(tx, input.request, { type: 'api_key', id: row.id })
  }
  await writeAudit(tx, {
    actor: { type: 'operator', id: input.viewer.id },
    action: 'integrations.api_key.created',
    entity: { type: 'api_key', id: row.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    after: {
      keyName: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      expiresAt: row.expiresAt,
    },
  })
  const [view] = await keyFacts(tx, [row], input)
  return { key: view, secret: key.text }
}

/**
 * Gives a key a new secret. The old one keeps working for the overlap
 * chosen, and not at all with `none`. A rotation during an overlap
 * ends the overlap before it: a key has two secrets at most.
 */
export async function rotateApiKey(
  tx: Tx,
  input: WriteContext & {
    keyId: string
    expectedVersion: number
    overlap: SecretOverlap
  }
) {
  const row = await lockKey(tx, input.keyId)
  assertFresh(row.version, input.expectedVersion)
  const viewer = await freshViewer(tx, input.viewer)
  const answer = apiKeyGate({
    state: apiKeyStateOf(row, input.now),
    permissions: viewer.permissions,
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'api_key',
      id: row.id,
    }),
  }).rotate
  if (!answer.allowed) throw refusalOf(answer)

  const key = newApiKey()
  const until = overlapEnd(input.overlap, input.now)
  const [updated] = await tx
    .update(apiKeys)
    .set({
      secretHash: hashApiKeySecret(key.secret),
      previousSecretHash: until ? row.secretHash : null,
      previousValidUntil: until,
    })
    .where(eq(apiKeys.id, row.id))
    .returning()
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: 'integrations.api_key.rotated',
    entity: { type: 'api_key', id: row.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { version: row.version },
    after: {
      version: updated.version,
      prefix: row.prefix,
      overlap: input.overlap,
      previousValidUntil: until,
    },
  })
  const [view] = await keyViews(tx, [updated], { ...input, viewer })
  return { key: view, secret: `${row.prefix}_${key.secret}` }
}

/** Revokes a key at once, with every secret it has. */
export async function revokeApiKey(
  tx: Tx,
  input: WriteContext & { keyId: string; expectedVersion: number }
) {
  const row = await lockKey(tx, input.keyId)
  assertFresh(row.version, input.expectedVersion)
  const viewer = await freshViewer(tx, input.viewer)
  const answer = apiKeyGate({
    state: apiKeyStateOf(row, input.now),
    permissions: viewer.permissions,
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'api_key',
      id: row.id,
    }),
  }).revoke
  if (!answer.allowed) throw refusalOf(answer)

  const [updated] = await tx
    .update(apiKeys)
    .set({
      revokedAt: input.now,
      previousSecretHash: null,
      previousValidUntil: null,
    })
    .where(eq(apiKeys.id, row.id))
    .returning()
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: 'integrations.api_key.revoked',
    entity: { type: 'api_key', id: row.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { state: apiKeyStateOf(row, input.now), version: row.version },
    after: { state: 'revoked', version: updated.version, prefix: row.prefix },
  })
  const [view] = await keyViews(tx, [updated], { ...input, viewer })
  return view
}

// Webhook endpoints

type EndpointRow = typeof webhookEndpoints.$inferSelect

/**
 * An endpoint's URL as the viewer may see it: whole for one who manages
 * integrations, without its path and query for one who only reads them.
 */
const urlFor = (viewer: OpsViewer, url: string) =>
  viewer.permissions.includes('ops:integrations:manage')
    ? url
    : maskedWebhookUrl(url)

/** The endpoints as the console shows them, without their gate (keyFacts). */
async function endpointFacts(
  db: Executor,
  rows: readonly EndpointRow[],
  input: { viewer: OpsViewer; auth: AuthAdapter; now: Date }
) {
  const ids = rows.map((row) => row.id)
  const counts =
    ids.length === 0
      ? []
      : await db
          .select({
            endpointId: webhookDeliveries.endpointId,
            state: webhookDeliveries.state,
            count: count(),
          })
          .from(webhookDeliveries)
          .innerJoin(
            integrationEvents,
            eq(integrationEvents.id, webhookDeliveries.eventId)
          )
          .where(
            and(
              inArray(webhookDeliveries.endpointId, ids),
              inArray(webhookDeliveries.state, ['waiting', 'failed']),
              // Counted as the list shows them
              notOwnedBy(input.viewer.id, integrationEvents.customerId)
            )
          )
          .groupBy(webhookDeliveries.endpointId, webhookDeliveries.state)
  const countOf = (id: string, state: WebhookDeliveryState) =>
    counts.find((row) => row.endpointId === id && row.state === state)?.count ??
    0
  const names = await namesOf(
    db,
    input.auth,
    rows.map((row) => row.createdBy)
  )
  return rows.map((row) => ({
    id: row.id,
    url: urlFor(input.viewer, row.url),
    eventTypes: row.eventTypes,
    status: row.status,
    createdBy: { id: row.createdBy, name: names.get(row.createdBy) ?? null },
    createdAt: row.createdAt.toISOString(),
    previousSecretUntil:
      row.previousSecretUntil &&
      row.previousSecretUntil.getTime() > input.now.getTime()
        ? row.previousSecretUntil.toISOString()
        : null,
    deliveries: {
      waiting: countOf(row.id, 'waiting'),
      failed: countOf(row.id, 'failed'),
    },
    version: row.version,
  }))
}

/** The endpoints with what the viewer may do with each. */
async function endpointViews(
  db: Executor,
  rows: readonly EndpointRow[],
  input: { viewer: OpsViewer; auth: AuthAdapter; now: Date }
) {
  const facts = await endpointFacts(db, rows, input)
  const activeEndpoints = await activeEndpointCount(db)
  return Promise.all(
    facts.map(async (endpoint) => ({
      ...endpoint,
      actions: webhookEndpointGate({
        status: endpoint.status,
        activeEndpoints,
        permissions: input.viewer.permissions,
        journey: await journeyCheckOf(db, input.viewer.journey, {
          type: 'webhook_endpoint',
          id: endpoint.id,
        }),
      }),
    }))
  )
}

const ENDPOINTS = 'ops-webhook-endpoints'

export async function listWebhookEndpoints(
  db: Executor,
  input: {
    cursor?: string
    limit: number
    viewer: OpsViewer
    auth: AuthAdapter
    now: Date
  }
) {
  const cursor = input.cursor ? decodeCursor(input.cursor, ENDPOINTS) : null
  if (input.cursor && !cursor) throw invalidCursor()
  const rows = await db
    .select()
    .from(webhookEndpoints)
    .where(
      cursor
        ? sql`(${webhookEndpoints.createdAt}, ${webhookEndpoints.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
        : undefined
    )
    .orderBy(...newestFirst(webhookEndpoints.createdAt, webhookEndpoints.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    endpoints: await endpointViews(db, page, input),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCursor({ at: last.createdAt, id: last.id }, ENDPOINTS)
        : null,
  }
}

async function findEndpoint(db: Executor, endpointId: string) {
  const [row] = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, endpointId))
  return recordOr404(row ?? null, 'webhook endpoint')
}

export async function getWebhookEndpoint(
  db: Executor,
  input: {
    endpointId: string
    viewer: OpsViewer
    auth: AuthAdapter
    now: Date
  }
) {
  const row = await findEndpoint(db, input.endpointId)
  const [view] = await endpointViews(db, [row], input)
  return {
    ...view,
    auditTrail: await auditTrail(db, {
      targetType: 'webhook_endpoint',
      targetId: row.id,
      permissions: input.viewer.permissions,
      auth: input.auth,
    }),
  }
}

/** How many endpoints are active now. */
async function activeEndpointCount(db: Executor): Promise<number> {
  const [{ active }] = await db
    .select({ active: count() })
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.status, 'active'))
  return active
}

/**
 * Waits for any other change to which endpoints are active, then counts
 * them. The lock is held to the commit, so the count stays true for it.
 */
async function lockedActiveCount(tx: Tx): Promise<number> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('webhook_endpoints:active', 0))`
  )
  return activeEndpointCount(tx)
}

/** Refuses one more active endpoint when as many are active as can be. */
async function assertRoomForActive(tx: Tx) {
  if ((await lockedActiveCount(tx)) >= MAX_ACTIVE_WEBHOOK_ENDPOINTS) {
    throw new ApiProblem({
      status: 409,
      code: INTEGRATION_ERROR_CODES.endpoint_limit,
      detail: endpointLimitMessage,
    })
  }
}

const hostOf = (url: string) => new URL(url).host

const typesInOrder = (types: readonly WebhookEventType[]) =>
  WEBHOOK_EVENT_TYPES.filter((type) => types.includes(type))

/**
 * Adds an endpoint, active, with a new signing secret. The URL is read
 * here for its form only. Where it leads is checked at every delivery,
 * since a name can resolve somewhere else by then (send.ts).
 */
export async function createWebhookEndpoint(
  tx: Tx,
  input: WriteContext & {
    url: string
    eventTypes: readonly WebhookEventType[]
    idempotencyKey: string | null
  }
) {
  const checked = checkWebhookUrl(input.url)
  if (!checked.ok) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [{ path: 'url', message: checked.message }],
    })
  }
  await assertRoomForActive(tx)
  const id = randomUUID()
  const secret = newWebhookSecret()
  const [row] = await tx
    .insert(webhookEndpoints)
    .values({
      id,
      url: checked.url,
      eventTypes: typesInOrder(input.eventTypes),
      secretBox: sealSecret(secret, id),
      createdBy: input.viewer.id,
      createdAt: input.now,
      idempotencyKey: input.idempotencyKey,
    })
    .returning()
  if (demoMode()) {
    await recordJourney(tx, input.request, {
      type: 'webhook_endpoint',
      id: row.id,
    })
  }
  await writeAudit(tx, {
    actor: { type: 'operator', id: input.viewer.id },
    action: 'integrations.webhook_endpoint.created',
    entity: { type: 'webhook_endpoint', id: row.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    // The host only: a URL's path or query can hold a token
    after: { host: hostOf(row.url), eventTypes: row.eventTypes },
  })
  const [view] = await endpointFacts(tx, [row], input)
  return { endpoint: view, secret }
}

async function lockEndpoint(tx: Tx, endpointId: string) {
  const [row] = await tx
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, endpointId))
    .for('update')
  return recordOr404(row ?? null, 'webhook endpoint')
}

async function endpointAnswer(
  tx: Tx,
  row: EndpointRow,
  viewer: OpsViewer,
  action: 'pause' | 'resume' | 'rotateSecret'
) {
  const answer = webhookEndpointGate({
    status: row.status,
    // A resume counts under the lock, so two cannot both take the last
    // place
    activeEndpoints:
      action === 'resume'
        ? await lockedActiveCount(tx)
        : await activeEndpointCount(tx),
    permissions: viewer.permissions,
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'webhook_endpoint',
      id: row.id,
    }),
  })[action]
  if (!answer.allowed) throw refusalOf(answer)
}

/**
 * Gives an endpoint a new signing secret. During the overlap every
 * webhook is signed with both, so the receiver can move to the new one
 * when it is ready. An old secret that no longer opens gets no overlap.
 */
export async function rotateWebhookSecret(
  tx: Tx,
  input: WriteContext & {
    endpointId: string
    expectedVersion: number
    overlap: SecretOverlap
  }
) {
  const row = await lockEndpoint(tx, input.endpointId)
  assertFresh(row.version, input.expectedVersion)
  const viewer = await freshViewer(tx, input.viewer)
  await endpointAnswer(tx, row, viewer, 'rotateSecret')

  const secret = newWebhookSecret()
  // An old secret that no longer opens, after AUTH_SECRET was replaced,
  // could sign nothing, so there is no overlap to keep it for
  const oldOpens = openSecretOrNull(row.secretBox, row.id) !== null
  const until = oldOpens ? overlapEnd(input.overlap, input.now) : null
  const [updated] = await tx
    .update(webhookEndpoints)
    .set({
      secretBox: sealSecret(secret, row.id),
      previousSecretBox: until ? row.secretBox : null,
      previousSecretUntil: until,
    })
    .where(eq(webhookEndpoints.id, row.id))
    .returning()
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: 'integrations.webhook_endpoint.secret_rotated',
    entity: { type: 'webhook_endpoint', id: row.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { version: row.version },
    after: {
      version: updated.version,
      overlap: input.overlap,
      previousSecretUntil: until,
    },
  })
  const [view] = await endpointViews(tx, [updated], { ...input, viewer })
  return { endpoint: view, secret }
}

/** Pauses or resumes an endpoint. */
export async function setWebhookEndpointStatus(
  tx: Tx,
  input: WriteContext & {
    endpointId: string
    expectedVersion: number
    status: WebhookEndpointStatus
  }
) {
  const row = await lockEndpoint(tx, input.endpointId)
  assertFresh(row.version, input.expectedVersion)
  const viewer = await freshViewer(tx, input.viewer)
  const resume = input.status === 'active'
  await endpointAnswer(tx, row, viewer, resume ? 'resume' : 'pause')

  const [updated] = await tx
    .update(webhookEndpoints)
    .set({ status: input.status })
    .where(eq(webhookEndpoints.id, row.id))
    .returning()
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: resume
      ? 'integrations.webhook_endpoint.resumed'
      : 'integrations.webhook_endpoint.paused',
    entity: { type: 'webhook_endpoint', id: row.id },
    severity: 'medium',
    trigger: 'api',
    requestId: input.requestId,
    before: { status: row.status, version: row.version },
    after: { status: updated.status, version: updated.version },
  })
  const [view] = await endpointViews(tx, [updated], { ...input, viewer })
  return view
}

// Deliveries

type DeliveryRow = typeof webhookDeliveries.$inferSelect
type EventRow = typeof integrationEvents.$inferSelect
type AttemptRow = typeof webhookAttempts.$inferSelect

const attemptView = (attempt: AttemptRow) => ({
  outcome: attempt.outcome,
  statusCode: attempt.statusCode,
  durationMs: attempt.durationMs,
  twoSignatures: attempt.twoSignatures,
  at: attempt.at.toISOString(),
})

function deliverySummary(
  delivery: DeliveryRow,
  event: EventRow,
  last: AttemptRow | undefined
) {
  return {
    id: delivery.id,
    endpointId: delivery.endpointId,
    event: {
      id: event.id,
      type: event.type,
      transferId: event.transferId,
      amount: formatDecimal(event.amount, getAsset(event.asset).scale),
      currency: event.asset,
      occurredAt: event.occurredAt.toISOString(),
    },
    state: delivery.state,
    tries: delivery.tries,
    maxTries: MAX_WEBHOOK_TRIES,
    nextAttemptAt: iso(delivery.nextAttemptAt),
    lastAttempt: last ? attemptView(last) : null,
    createdAt: delivery.createdAt.toISOString(),
  }
}

const DELIVERIES = 'ops-webhook-deliveries'

/**
 * The deliveries of one endpoint, newest first. A delivery about a
 * transfer of the person asking is left out, as every list of the
 * console leaves out their own records.
 */
export async function listWebhookDeliveries(
  db: Executor,
  input: {
    endpointId: string
    state?: WebhookDeliveryState
    cursor?: string
    limit: number
    viewer: OpsViewer
  }
) {
  await findEndpoint(db, input.endpointId)
  const list = `${DELIVERIES}:${input.endpointId}:${input.state ?? 'all'}`
  const cursor = input.cursor ? decodeCursor(input.cursor, list) : null
  if (input.cursor && !cursor) throw invalidCursor()
  const rows = await db
    .select({ delivery: webhookDeliveries, event: integrationEvents })
    .from(webhookDeliveries)
    .innerJoin(
      integrationEvents,
      eq(integrationEvents.id, webhookDeliveries.eventId)
    )
    .where(
      and(
        eq(webhookDeliveries.endpointId, input.endpointId),
        input.state ? eq(webhookDeliveries.state, input.state) : undefined,
        notOwnedBy(input.viewer.id, integrationEvents.customerId),
        cursor
          ? sql`(${webhookDeliveries.createdAt}, ${webhookDeliveries.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
          : undefined
      )
    )
    .orderBy(...newestFirst(webhookDeliveries.createdAt, webhookDeliveries.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const ids = page.map((row) => row.delivery.id)
  const lastAttempts =
    ids.length === 0
      ? []
      : await db
          .selectDistinctOn([webhookAttempts.deliveryId])
          .from(webhookAttempts)
          .where(inArray(webhookAttempts.deliveryId, ids))
          .orderBy(webhookAttempts.deliveryId, desc(webhookAttempts.id))
  const lastOf = new Map(lastAttempts.map((row) => [row.deliveryId, row]))
  const last = page.at(-1)
  return {
    deliveries: page.map(({ delivery, event }) =>
      deliverySummary(delivery, event, lastOf.get(delivery.id))
    ),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCursor(
            { at: last.delivery.createdAt, id: last.delivery.id },
            list
          )
        : null,
  }
}

/** A delivery with its event, or 404 for none and for one about the viewer. */
async function findDelivery(
  db: Executor,
  deliveryId: string,
  viewerId: string,
  lock: boolean
) {
  const query = db
    .select({ delivery: webhookDeliveries, event: integrationEvents })
    .from(webhookDeliveries)
    .innerJoin(
      integrationEvents,
      eq(integrationEvents.id, webhookDeliveries.eventId)
    )
    .where(
      and(
        eq(webhookDeliveries.id, deliveryId),
        notOwnedBy(viewerId, integrationEvents.customerId)
      )
    )
  const [row] = lock
    ? await query.for('update', { of: webhookDeliveries })
    : await query
  return recordOr404(row ?? null, 'delivery')
}

async function deliveryView(
  db: Executor,
  input: {
    delivery: DeliveryRow
    event: EventRow
    viewer: OpsViewer
    auth: AuthAdapter
  }
) {
  const { delivery, event, viewer } = input
  const endpoint = await findEndpoint(db, delivery.endpointId)
  const attempts = await db
    .select()
    .from(webhookAttempts)
    .where(eq(webhookAttempts.deliveryId, delivery.id))
    .orderBy(webhookAttempts.id)
  const sink = demoMode()
    ? await db
        .select()
        .from(demoWebhookReceipts)
        .where(eq(demoWebhookReceipts.deliveryId, delivery.id))
        .orderBy(demoWebhookReceipts.receivedAt, demoWebhookReceipts.id)
    : null
  return {
    ...deliverySummary(delivery, event, attempts.at(-1)),
    endpoint: {
      id: endpoint.id,
      url: urlFor(viewer, endpoint.url),
      status: endpoint.status,
    },
    attempts: attempts.map(attemptView),
    sink:
      sink?.map((receipt) => ({
        receivedAt: receipt.receivedAt.toISOString(),
        signatureChecked: receipt.signatureChecked,
        answered: receipt.answered,
        body: receipt.body,
      })) ?? null,
    version: delivery.version,
    actions: webhookDeliveryGate({
      state: delivery.state,
      endpointStatus: endpoint.status,
      permissions: viewer.permissions,
      // A delivery belongs to the tour that made its endpoint
      journey: await journeyCheckOf(db, viewer.journey, {
        type: 'webhook_endpoint',
        id: endpoint.id,
      }),
    }),
    auditTrail: await auditTrail(db, {
      targetType: 'webhook_delivery',
      targetId: delivery.id,
      permissions: viewer.permissions,
      auth: input.auth,
    }),
  }
}

export async function getWebhookDelivery(
  db: Executor,
  input: { deliveryId: string; viewer: OpsViewer; auth: AuthAdapter }
) {
  const row = await findDelivery(db, input.deliveryId, input.viewer.id, false)
  return deliveryView(db, { ...row, viewer: input.viewer, auth: input.auth })
}

/**
 * Sends a delivery again: a new round of tries, the first one queued
 * now, with the same `webhook-id`, so a receiver that had it already
 * can tell. The caller starts background work once this commits.
 */
export async function sendWebhookAgain(
  tx: Tx,
  input: WriteContext & { deliveryId: string; expectedVersion: number }
) {
  const row = await findDelivery(tx, input.deliveryId, input.viewer.id, true)
  assertFresh(row.delivery.version, input.expectedVersion)
  const viewer = await freshViewer(tx, input.viewer)
  const endpoint = await findEndpoint(tx, row.delivery.endpointId)
  const answer = webhookDeliveryGate({
    state: row.delivery.state,
    endpointStatus: endpoint.status,
    permissions: viewer.permissions,
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'webhook_endpoint',
      id: endpoint.id,
    }),
  }).sendAgain
  if (!answer.allowed) throw refusalOf(answer)

  const send = row.delivery.sends + 1
  const [updated] = await tx
    .update(webhookDeliveries)
    .set({
      state: 'waiting',
      tries: 0,
      sends: send,
      nextAttemptAt: input.now,
      finishedAt: null,
    })
    .where(eq(webhookDeliveries.id, row.delivery.id))
    .returning()
  await append(tx, deliveryEvent(updated.id, send))
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: 'integrations.webhook_delivery.sent_again',
    entity: { type: 'webhook_delivery', id: updated.id },
    severity: 'medium',
    trigger: 'api',
    requestId: input.requestId,
    before: { state: row.delivery.state, version: row.delivery.version },
    after: {
      state: updated.state,
      version: updated.version,
      type: row.event.type,
      customerId: row.event.customerId,
    },
  })
  return deliveryView(tx, {
    delivery: updated,
    event: row.event,
    viewer,
    auth: input.auth,
  })
}

/**
 * Whether a key a create request made has since stopped working. A
 * replay of that request then answers 409 instead of the old "created"
 * (ADR 0005).
 */
export async function isApiKeyClosed(tx: Tx, keyId: string): Promise<boolean> {
  const [row] = await tx.select().from(apiKeys).where(eq(apiKeys.id, keyId))
  return row ? apiKeyStateOf(row, getRouteRuntime().now()) !== 'active' : false
}
