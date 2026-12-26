import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Permission } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import {
  CONVERSION_POLLING_MAX_AGE_MS,
  conversionPollDelayMs,
} from '~domain/conversions/conversion'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import {
  encodeOpsConversionCursor,
  opsConversionView,
} from '~server/conversions/ops-read'
import type { Conversion } from '~server/conversions/store'
import { conversionSweeper } from '~server/conversions/sweeper'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { auditLog, conversions, outboxEvents } from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances } from '~server/ledger/balances'
import { health } from '~server/ledger/health'
import { append } from '~server/outbox/append'
import {
  createMockIssuer,
  issuerProvider,
  type IssuerPort,
} from '~server/providers/issuer'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { submitTestConversion } from '~test/setup/test-orders'

import { POST as pollConversionAgain } from './[conversionId]/poll-again/route'
import { GET as getOpsConversion } from './[conversionId]/route'
import { GET as listOpsConversions } from './route'

// The conversion routes of the ops console, called the way Next.js
// calls them, on a real database, with the mock issuer behind a counter
// of the questions it is asked.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type OpsConversion = components['schemas']['OpsConversion']
type OpsConversionSummary = components['schemas']['OpsConversionSummary']

const handlers: Record<string, Handler> = {
  listOpsConversions,
  getOpsConversion,
  pollConversionAgain,
}

const DELAY_SECONDS = 20

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-04-01T09:00:00.000Z')

/** The references the issuer was asked the status of, in order. */
let asked: string[] = []

function countingIssuer(): IssuerPort {
  const inner = createMockIssuer({ delaySeconds: () => DELAY_SECONDS })
  return {
    mint: (input) => inner.mint(input),
    burn: (input) => inner.burn(input),
    status: (ref, now) => {
      asked.push(ref)
      return inner.status(ref, now)
    },
    find: (key, now) => inner.find(key, now),
  }
}

function useRuntime(db: TestDb, auth: TestAuth) {
  setRouteRuntime({
    databaseConfigured: true,
    db: db.db,
    auth: auth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
}

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  testAuth = createTestAuth(t)
  useRuntime(t, testAuth)
})

afterAll(async () => {
  issuerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  asked = []
  issuerProvider.override(countingIssuer())
})

interface Person {
  id: string
  name: string
  cookie: string
}

async function person(roles: Role[] = [], auth = testAuth, db = t) {
  const user = await createTestUser(auth, db)
  if (roles.length > 0) {
    await withTx(db.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return {
    id: user.id,
    name: user.name,
    cookie: await signIn(auth, user),
  } satisfies Person
}

interface CallOptions {
  cookie?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  key?: string
}

function call(operationId: string, options: CallOptions = {}) {
  const contract = contracts.find((c) => c.operationId === operationId)
  if (!contract) throw new Error(`No contract named ${operationId}`)
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const search = options.query
    ? `?${new URLSearchParams(options.query).toString()}`
    : ''
  const headers = new Headers({ origin: TEST_ORIGIN })
  if (options.cookie) headers.set('cookie', options.cookie)
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handlers[operationId](
    new Request(`${TEST_ORIGIN}${path}${search}`, {
      method: contract.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

const pollAgain = (
  who: Person,
  conversion: Conversion,
  options: CallOptions = {}
) =>
  call('pollConversionAgain', {
    cookie: who.cookie,
    params: { conversionId: conversion.id },
    body: { expectedVersion: conversion.version, note: 'ISSUER_STILL_WORKING' },
    ...options,
  })

const stuckConversion = (options: { customerId?: string } = {}) =>
  submitTestConversion(t, { now: clock, ...options })

const findConversion = async (id: string) =>
  (await t.db.select().from(conversions).where(eq(conversions.id, id)))[0]

const eventsOf = (conversion: Conversion) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, 'conversion'),
        eq(outboxEvents.aggregateId, conversion.id)
      )
    )
    .orderBy(outboxEvents.id)

const opsRowsOf = (conversion: Conversion) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, 'conversion'),
        eq(auditLog.entityId, conversion.id),
        eq(auditLog.action, 'conversions.conversion.polling_restarted')
      )
    )

/** One run of background work, as a kick or the tick would start it. */
const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 10_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => clock,
  })

describe('every role against every conversion route', () => {
  const expected: Record<string, Record<Role | 'no role', number>> = {
    listOpsConversions: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    getOpsConversion: {
      customer: 403,
      ops_reviewer: 200,
      ops_admin: 200,
      auditor: 200,
      'no role': 403,
    },
    pollConversionAgain: {
      customer: 403,
      ops_reviewer: 403,
      ops_admin: 200,
      auditor: 403,
      'no role': 403,
    },
  }
  const rows = Object.keys(expected).flatMap((operationId) =>
    [...ROLES, 'no role' as const].map(
      (role) => [operationId, role, expected[operationId][role]] as const
    )
  )

  it('covers every conversion route of the console', () => {
    expect(Object.keys(expected).sort()).toEqual(
      contracts
        .filter((contract) =>
          contract.path.startsWith('/api/ops/v1/conversions')
        )
        .map((contract) => contract.operationId)
        .sort()
    )
  })

  it.each(rows)('%s as %s: %i', async (operationId, role, status) => {
    const caller = await person(role === 'no role' ? [] : [role])
    const conversion = await stuckConversion()
    const writes = operationId === 'pollConversionAgain'

    const response = writes
      ? await pollAgain(caller, conversion)
      : await call(operationId, {
          cookie: caller.cookie,
          params: { conversionId: conversion.id },
        })

    expect(response.status).toBe(status)
    if (status === 403) {
      expect((await problemOf(response)).code).toBe('FORBIDDEN')
    }
    if (!writes || status !== 200) {
      expect((await findConversion(conversion.id)).version).toBe(
        conversion.version
      )
    }
  })
})

describe('POST /api/ops/v1/conversions/{conversionId}/poll-again', () => {
  it('starts polling again from now, with one poll queued and one audit row', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await stuckConversion()

    const response = await pollAgain(admin, conversion)

    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsConversion
    const attempt = conversion.attempt + 1
    expect(body).toMatchObject({
      id: conversion.id,
      state: 'submitted',
      pollingSince: clock.toISOString(),
      pollingEndsAt: new Date(
        clock.getTime() + CONVERSION_POLLING_MAX_AGE_MS
      ).toISOString(),
      attempt,
      nextAttemptAt: new Date(
        clock.getTime() + conversionPollDelayMs(attempt + 1)
      ).toISOString(),
      stuck: null,
      // The poll it queued is what runs next, so the gate waits for it
      actions: {
        pollAgain: { allowed: false, reason: 'CONVERSION_CHECK_RUNNING' },
      },
    })
    expect(body.version).toBe(conversion.version + 1)
    // The date the customer sees is left alone
    expect(body.createdAt).toBe(conversion.createdAt.toISOString())

    const events = await eventsOf(conversion)
    expect(events.map((event) => [event.type, event.status])).toEqual([
      ['conversion.created', 'done'],
      ['conversion.poll', 'pending'],
    ])
    expect(events[1].payload).toEqual({
      conversionId: conversion.id,
      attempt,
    })

    const rows = await opsRowsOf(conversion)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      severity: 'high',
      trigger: 'api',
      actorType: 'operator',
      actorId: admin.id,
      requestId: response.headers.get('x-request-id'),
      after: {
        note: 'ISSUER_STILL_WORKING',
        customerId: conversion.customerId,
      },
    })
    expect(asked).toEqual([])
  })

  it('has the issuer asked by the next run of background work', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await stuckConversion()
    // Past the issuer's delay, so its answer is final
    clock = new Date(clock.getTime() + 30_000)
    expect((await pollAgain(admin, conversion)).status).toBe(200)

    await work()

    expect(asked.filter((ref) => ref === conversion.providerRef)).toHaveLength(
      1
    )
    const after = await findConversion(conversion.id)
    expect(after.state).toBe('confirmed')
    const [acusd] = (
      await customerBalances(t.db, conversion.customerId)
    ).filter((row) => row.asset.code === 'ACUSD')
    expect(acusd).toMatchObject({ available: 250_000_000n, pending: 0n })
    expect(await health(t.db)).toMatchObject({ ok: true })
  })

  it('refuses a conversion that is not past its polling age, and writes nothing', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await submitTestConversion(t, {
      now: clock,
      stuck: false,
    })

    const response = await pollAgain(admin, conversion)

    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'CONVERSION_STILL_POLLED',
      detail:
        'The issuer is still asked about this conversion. That stops in 1 day.',
    })
    expect(await findConversion(conversion.id)).toEqual(conversion)
    expect((await eventsOf(conversion)).map((event) => event.type)).toEqual([
      'conversion.created',
    ])
    expect(await opsRowsOf(conversion)).toEqual([])
  })

  it.each([
    [
      'a dead poll',
      'dead' as const,
      true,
      'CONVERSION_HELD_BACK',
      'A dead event holds this conversion back. Requeue its event from the outbox first.',
    ],
    [
      'a dead poll, before its age',
      'dead' as const,
      false,
      'CONVERSION_HELD_BACK',
      'A dead event holds this conversion back. Requeue its event from the outbox first.',
    ],
    [
      'a poll still being tried',
      'pending' as const,
      true,
      'CONVERSION_CHECK_RUNNING',
      'A check of this conversion is still running. Wait for it to end.',
    ],
  ])(
    'refuses a conversion with %s, and writes nothing',
    async (_, status, stuck, code, detail) => {
      const admin = await person(['ops_admin'])
      const made = await submitTestConversion(t, { now: clock, stuck })
      // The last poll of an issuer outage, dead or waiting for its next try
      const { eventId } = await append(t.db, {
        aggregateType: 'conversion',
        aggregateId: made.id,
        type: 'conversion.poll',
        key: 'attempt:1',
        payload: { conversionId: made.id, attempt: 1 },
      })
      await t.db
        .update(outboxEvents)
        .set({ status, attempts: status === 'dead' ? 33 : 2 })
        .where(eq(outboxEvents.eventId, eventId))
      const conversion = await findConversion(made.id)

      const response = await pollAgain(admin, conversion)

      expect(response.status).toBe(409)
      expect(await problemOf(response)).toMatchObject({ code, detail })
      expect(await findConversion(made.id)).toEqual(conversion)
      expect((await eventsOf(made)).map((event) => event.type)).toEqual([
        'conversion.created',
        'conversion.poll',
      ])
      expect(await opsRowsOf(made)).toEqual([])

      // The detail says the same, and why it is stuck
      const read = (await (
        await call('getOpsConversion', {
          cookie: admin.cookie,
          params: { conversionId: made.id },
        })
      ).json()) as OpsConversion
      expect(read.actions.pollAgain).toMatchObject({ reason: code })
      if (status === 'dead') expect(read.stuck).toBe('held_back')
    }
  )

  it('runs a repeated request once', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await stuckConversion()
    const key = crypto.randomUUID()

    const first = await pollAgain(admin, conversion, { key })
    const again = await pollAgain(admin, conversion, { key })

    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
    expect(await eventsOf(conversion)).toHaveLength(2)
    expect(await opsRowsOf(conversion)).toHaveLength(1)
  })

  it('refuses an old copy with STALE_RECORD, and writes nothing', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await stuckConversion()
    await t.db
      .update(conversions)
      .set({ attempt: conversion.attempt + 3 })
      .where(eq(conversions.id, conversion.id))

    const response = await pollAgain(admin, conversion)

    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('STALE_RECORD')
    expect(await eventsOf(conversion)).toHaveLength(1)
    expect(await opsRowsOf(conversion)).toEqual([])
  })

  it('refuses a conversion that ended', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await stuckConversion()
    await t.db
      .update(conversions)
      .set({ state: 'failed', reasonCode: 'CHAIN_FAILED' })
      .where(eq(conversions.id, conversion.id))
    const ended = await pollAgain(admin, await findConversion(conversion.id))
    expect(ended.status).toBe(409)
    expect(await problemOf(ended)).toMatchObject({
      code: 'CONVERSION_NOT_SUBMITTED',
      detail: 'This conversion failed. There is nothing to ask the issuer.',
    })
  })

  it('answers 404 to the customer the conversion belongs to, and lists it for nobody else', async () => {
    const both = await person(['ops_admin', 'customer'])
    const customer = (await customerOfUser(t.db, both.id))!
    const own = await stuckConversion({ customerId: customer.id })

    for (const response of [
      await call('getOpsConversion', {
        cookie: both.cookie,
        params: { conversionId: own.id },
      }),
      await pollAgain(both, own),
      await pollAgain(both, { ...own, version: own.version + 7 }),
    ]) {
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    expect(await opsRowsOf(own)).toEqual([])
    for (const view of ['all', 'stuck']) {
      const list = (await (
        await call('listOpsConversions', {
          cookie: both.cookie,
          query: { view, customerId: customer.id },
        })
      ).json()) as { conversions: OpsConversionSummary[] }
      expect(list.conversions).toEqual([])
    }

    const other = await person(['ops_admin'])
    expect((await pollAgain(other, own)).status).toBe(200)
  })

  it('needs a note from the list, and no code', async () => {
    const admin = await person(['ops_admin'])
    const conversion = await stuckConversion()
    for (const body of [
      { expectedVersion: conversion.version },
      { expectedVersion: conversion.version, note: 'Try again please' },
    ]) {
      expect((await pollAgain(admin, conversion, { body })).status).toBe(422)
    }
    expect((await pollAgain(admin, conversion)).status).toBe(200)
  })
})

describe('GET /api/ops/v1/conversions/{conversionId}', () => {
  it('shows the conversion, its customer, moves, journals, trail, events and gate', async () => {
    const user = await createTestUser(testAuth, t)
    const customer = await createTestCustomer(t, { userId: user.id })
    const conversion = await stuckConversion({ customerId: customer.id })
    const auditor = await person(['auditor'])

    const response = await call('getOpsConversion', {
      cookie: auditor.cookie,
      params: { conversionId: conversion.id },
    })

    expect(response.status).toBe(200)
    const body = (await response.json()) as OpsConversion
    expect(body).toMatchObject({
      id: conversion.id,
      direction: 'mint',
      usdAmount: '250.00',
      acusdAmount: '250.000000',
      state: 'submitted',
      stuck: 'polling_ended',
      issuerReference: conversion.providerRef,
      customer: { id: customer.id, userId: user.id, name: user.name },
      actions: {
        pollAgain: {
          allowed: false,
          reason: 'CONVERSION_RESOLVE_NOT_PERMITTED',
        },
      },
    })
    expect(body.timeline.map((step) => [step.state, step.tone])).toEqual([
      ['locked', 'done'],
      ['submitted', 'current'],
    ])
    expect((body.postings ?? []).map((posting) => posting.kind)).toEqual([
      'conversion.mint.locked',
      'conversion.mint.reserved',
      'conversion.mint.submitted',
    ])
    expect(body.auditTrail?.entries.map((entry) => entry.action)).toEqual([
      'conversions.conversion.requested',
      'conversions.conversion.submitted',
    ])
    expect(body.events).toEqual([
      expect.objectContaining({ type: 'conversion.created', status: 'done' }),
    ])
  })

  it('leaves the audit trail out for a role that does not read the audit log', async () => {
    const reviewer = await person(['ops_reviewer'])
    const conversion = await stuckConversion()
    const response = await call('getOpsConversion', {
      cookie: reviewer.cookie,
      params: { conversionId: conversion.id },
    })
    expect(((await response.json()) as OpsConversion).auditTrail).toBeNull()
  })

  it('sends the journals and the events only to a role that reads the ledger and the outbox', async () => {
    const conversion = await stuckConversion()
    const view = (permissions: Permission[]) =>
      opsConversionView(t.db, {
        conversion,
        auth: testAuth.adapter,
        viewer: { id: 'user_reader', permissions },
        now: clock,
      })

    expect(await view(['ops:orders:read'])).toMatchObject({
      postings: null,
      events: null,
      auditTrail: null,
    })
    const all = await view([
      'ops:orders:read',
      'ops:ledger:read',
      'ops:outbox:read',
    ])
    expect(all.postings).toHaveLength(3)
    expect(all.events).toHaveLength(1)
  })

  it('answers 404 for a conversion that does not exist', async () => {
    const reviewer = await person(['ops_reviewer'])
    const response = await call('getOpsConversion', {
      cookie: reviewer.cookie,
      params: { conversionId: crypto.randomUUID() },
    })
    expect(response.status).toBe(404)
  })
})

describe('GET /api/ops/v1/conversions', () => {
  let own: TestDb
  let ownAuth: TestAuth
  let reviewer: Person
  const made: Conversion[] = []

  beforeAll(async () => {
    own = await createTestDb({ poolMax: 10 })
    ownAuth = createTestAuth(own)
    useRuntime(own, ownAuth)
    reviewer = await person(['ops_reviewer'], ownAuth, own)
    // Past its age, polled, held back by a dead poll, polled, past its age
    for (const stuck of [true, false, false, false, true]) {
      clock = new Date(clock.getTime() + 60_000)
      made.push(await submitTestConversion(own, { now: clock, stuck }))
    }
    const { eventId } = await append(own.db, {
      aggregateType: 'conversion',
      aggregateId: made[2].id,
      type: 'conversion.poll',
      key: 'attempt:1',
      payload: { conversionId: made[2].id, attempt: 1 },
    })
    await own.db
      .update(outboxEvents)
      .set({ status: 'dead' })
      .where(eq(outboxEvents.eventId, eventId))
  })

  afterAll(async () => {
    useRuntime(t, testAuth)
    await own.close()
  })

  const page = async (query: Record<string, string> = {}) => {
    const response = await call('listOpsConversions', {
      cookie: reviewer.cookie,
      query,
    })
    expect(response.status).toBe(200)
    return (await response.json()) as {
      conversions: OpsConversionSummary[]
      nextCursor: string | null
    }
  }

  const ids = (rows: { id: string }[]) => rows.map((row) => row.id)

  it('lists every conversion newest first, each with why it is stuck', async () => {
    const { conversions: rows } = await page()
    expect(ids(rows)).toEqual(ids([...made].reverse()))
    expect(rows.map((row) => row.stuck)).toEqual([
      'polling_ended',
      null,
      'held_back',
      null,
      'polling_ended',
    ])
  })

  it('lists the stuck conversions oldest first, the same ones the sweeper counts', async () => {
    const { conversions: rows } = await page({ view: 'stuck' })
    expect(ids(rows)).toEqual(ids([made[0], made[2], made[4]]))
    const { stuck } = await conversionSweeper.run(own.db, {
      now: clock,
      budgetMs: 5_000,
    })
    expect(stuck).toBe(rows.length)
  })

  it('walks a view a page at a time, and narrows it by every filter', async () => {
    const first = await page({ view: 'stuck', limit: '2' })
    const second = await page({
      view: 'stuck',
      limit: '2',
      cursor: first.nextCursor!,
    })
    expect([...ids(first.conversions), ...ids(second.conversions)]).toEqual(
      ids([made[0], made[2], made[4]])
    )
    expect(second.nextCursor).toBeNull()

    expect(ids((await page({ conversionId: made[1].id })).conversions)).toEqual(
      [made[1].id]
    )
    expect(
      ids((await page({ customerId: made[3].customerId })).conversions)
    ).toEqual([made[3].id])
    expect((await page({ direction: 'burn' })).conversions).toEqual([])
    expect((await page({ state: 'confirmed' })).conversions).toEqual([])
  })

  it('refuses a cursor of another view', async () => {
    const response = await call('listOpsConversions', {
      cookie: reviewer.cookie,
      query: {
        cursor: encodeOpsConversionCursor(
          { at: new Date(), id: crypto.randomUUID() },
          'all'
        ),
        view: 'stuck',
      },
    })
    expect(response.status).toBe(422)
  })
})
