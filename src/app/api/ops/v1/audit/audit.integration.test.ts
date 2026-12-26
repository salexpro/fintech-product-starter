import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { AuditEntry } from '~domain/audit/types'
import { ROLES, type Role } from '~domain/authz/roles'
import { customerAccountCode } from '~domain/ledger/accounts'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { writeAudit } from '~server/audit/write'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import {
  auditLog,
  conversions,
  kycApplications,
  ledgerAccounts,
  ledgerJournals,
  orders,
  outboxEvents,
  screeningHolds,
  systemSwitches,
  transfers,
  withdrawalDestinations,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { POST as verifyStepUp } from '../../../v1/step-up/verify/route'
import { GET as getLedgerHealth } from '../ledger/health/route'
import { GET as getJournal } from '../ledger/journals/[journalId]/route'
import { GET as listJournals } from '../ledger/journals/route'
import { POST as requeueOutboxEvent } from '../outbox/events/[eventId]/requeue/route'
import { GET as getOutboxEvent } from '../outbox/events/[eventId]/route'
import { GET as listOutboxEvents } from '../outbox/events/route'
import { GET as getOutboxSummary } from '../outbox/summary/route'
import { PUT as setOutboxSwitch } from '../switches/[key]/route'
import { GET as listOutboxSwitches } from '../switches/route'
import { GET as getAuditEntry } from './[auditId]/route'
import { GET as listAuditEntries } from './route'

// The audit log routes of the ops console, on a real database, and an
// auditor going through every system screen of the console.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type AuditEntrySummary = components['schemas']['AuditEntrySummary']
type AuditEntryBody = components['schemas']['AuditEntry']
type AuditPage = { entries: AuditEntrySummary[]; nextCursor: string | null }

const handlers: Record<string, Handler> = {
  listAuditEntries,
  getAuditEntry,
  getOutboxSummary,
  listOutboxEvents,
  getOutboxEvent,
  requeueOutboxEvent,
  listOutboxSwitches,
  setOutboxSwitch,
  getLedgerHealth,
  listJournals,
  getJournal,
  verifyStepUp,
}

let t: TestDb
let testAuth: TestAuth
let clock = new Date()
let admin: Person

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
  admin = await person(['ops_admin'])
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

interface Person {
  id: string
  name: string
  totpSecret: string
  cookie: string
}

async function person(roles: Role[] = []): Promise<Person> {
  const totpSecret = `audit-test-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, { totpSecret })
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return {
    id: user.id,
    name: user.name,
    totpSecret,
    cookie: await signIn(testAuth, user),
  }
}

interface CallOptions {
  cookie?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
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
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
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

async function verify(
  who: Person,
  scope: string,
  /** What the code is for, where it covers one request. */
  request?: Pick<CallOptions, 'params' | 'body'>
) {
  clock = new Date(clock.getTime() + 30_000)
  const response = await call('verifyStepUp', {
    cookie: who.cookie,
    body: {
      scope,
      request,
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
  expect(response.status).toBe(200)
}

async function list(query: Record<string, string>, who: Person = admin) {
  const response = await call('listAuditEntries', { cookie: who.cookie, query })
  expect(response.status).toBe(200)
  return (await response.json()) as AuditPage
}

const write = (entry: Partial<AuditEntry> & Pick<AuditEntry, 'action'>) =>
  writeAudit(t.db, {
    actor: { type: 'system' },
    entity: { type: 'transfer', id: crypto.randomUUID() },
    trigger: 'system',
    ...entry,
  })

describe('every role against every audit route', () => {
  const expected = {
    customer: 403,
    ops_reviewer: 403,
    ops_admin: 200,
    auditor: 200,
    'no role': 403,
  }

  it('covers every audit route', () => {
    expect(
      contracts
        .filter((contract) => contract.path.startsWith('/api/ops/v1/audit'))
        .map((contract) => contract.operationId)
        .sort()
    ).toEqual(['getAuditEntry', 'listAuditEntries'])
  })

  it.each(['listAuditEntries', 'getAuditEntry'])(
    '%s, as every role',
    async (operationId) => {
      const row = await write({ action: 'transfers.transfer.created' })
      for (const role of [...ROLES, 'no role' as const]) {
        const caller = await person(role === 'no role' ? [] : [role])
        const response = await call(operationId, {
          cookie: caller.cookie,
          params: { auditId: row.id.toString() },
        })
        expect(response.status, role).toBe(expected[role])
        if (expected[role] === 403) {
          expect((await problemOf(response)).code).toBe('FORBIDDEN')
        }
      }
    }
  )
})

describe('GET /api/ops/v1/audit', () => {
  it('lists newest first, and walks the pages once each', async () => {
    const targetId = crypto.randomUUID()
    const rows = []
    for (const action of [
      'transfers.transfer.created',
      'transfers.transfer.parked',
      'transfers.transfer.unparked',
    ] as const) {
      rows.push(
        await write({ action, entity: { type: 'transfer', id: targetId } })
      )
    }

    const seen: AuditEntrySummary[] = []
    let cursor: string | null = null
    do {
      const page: AuditPage = await list({
        targetId,
        limit: '2',
        ...(cursor ? { cursor } : {}),
      })
      expect(page.entries.length).toBeLessThanOrEqual(2)
      seen.push(...page.entries)
      cursor = page.nextCursor
    } while (cursor)

    expect(seen.map((entry) => entry.id)).toEqual(
      rows.map((row) => row.id.toString()).reverse()
    )
    expect(seen[0]).toMatchObject({
      action: 'transfers.transfer.unparked',
      target: {
        type: 'transfer',
        id: targetId,
        opsPath: `/ops/transfers/${targetId}`,
      },
    })
  })

  it('narrows the list with each filter', async () => {
    const operator = await person(['ops_admin'])
    const switchRow = await write({
      actor: { type: 'operator', id: operator.id },
      action: 'system.switch.changed',
      entity: { type: 'system_switch', id: OUTBOX_PAUSED_SWITCH },
      severity: 'critical',
      trigger: 'api',
    })
    const eventId = crypto.randomUUID()
    const deadRow = await write({
      action: 'outbox.event.dead',
      entity: { type: 'outbox_event', id: eventId },
      severity: 'high',
    })
    const lowRow = await write({
      actor: { type: 'user', id: 'user_jordan' },
      action: 'transfers.transfer.created',
      severity: 'low',
    })
    // An old row, written straight to the table, for the time range
    const [oldRow] = await t.db
      .insert(auditLog)
      .values({
        at: new Date('2021-03-01T00:00:00.000Z'),
        actorType: 'system',
        action: 'ledger.journal.posted',
        entityType: 'ledger_journal',
        entityId: crypto.randomUUID(),
        trigger: 'system',
      })
      .returning()

    const all = (await list({ limit: '100' })).entries
    const ids = (page: AuditPage) => page.entries.map((entry) => entry.id)

    const cases: [
      Record<string, string>,
      (e: AuditEntrySummary) => boolean,
      string,
    ][] = [
      [
        { actorType: 'user' },
        (e) => e.actor.type === 'user',
        lowRow.id.toString(),
      ],
      [
        { actorId: operator.id },
        (e) => e.actor.id === operator.id,
        switchRow.id.toString(),
      ],
      [
        { action: 'outbox.event.dead' },
        (e) => e.action === 'outbox.event.dead',
        deadRow.id.toString(),
      ],
      [
        { targetType: 'system_switch' },
        (e) => e.target.type === 'system_switch',
        switchRow.id.toString(),
      ],
      [
        { targetId: eventId },
        (e) => e.target.id === eventId,
        deadRow.id.toString(),
      ],
      [
        { minSeverity: 'high' },
        (e) => e.severity === 'high' || e.severity === 'critical',
        deadRow.id.toString(),
      ],
      [
        { to: '2022-01-01T00:00:00.000Z' },
        (e) => e.at < '2022',
        oldRow.id.toString(),
      ],
    ]
    for (const [query, matches, mustHold] of cases) {
      const page = await list({ limit: '100', ...query })
      const label = JSON.stringify(query)
      expect(page.entries.length, label).toBeGreaterThan(0)
      expect(page.entries.length, label).toBeLessThan(all.length)
      expect(page.entries.every(matches), label).toBe(true)
      expect(ids(page), label).toContain(mustHold)
    }

    const recent = await list({
      limit: '100',
      from: '2022-01-01T00:00:00.000Z',
    })
    expect(ids(recent)).not.toContain(oldRow.id.toString())
    expect(ids(recent)).toContain(lowRow.id.toString())

    // Filters together narrow further
    expect(
      ids(
        await list({
          actorType: 'operator',
          minSeverity: 'critical',
          actorId: operator.id,
        })
      )
    ).toEqual([switchRow.id.toString()])

    // Names of people come through the auth provider
    const named = (await list({ actorId: operator.id })).entries[0]
    expect(named.actor).toEqual({
      type: 'operator',
      id: operator.id,
      name: operator.name,
    })
  })

  it('refuses a cursor it did not write and filters that are not values', async () => {
    for (const query of <Record<string, string>[]>[
      { cursor: 'nope' },
      { minSeverity: 'severe' },
      { targetType: 'spaceship' },
      { from: 'yesterday' },
      // Postgres takes no year 0, and the API never sends one
      { from: '0000-01-01T00:00:00Z' },
      { to: '0000-12-31T23:59:59Z' },
      { action: 'Outbox Event Dead' },
    ]) {
      const response = await call('listAuditEntries', {
        cookie: admin.cookie,
        query,
      })
      expect(response.status, JSON.stringify(query)).toBe(422)
    }
    // The earliest time a row can have is still a time to ask from
    const earliest = await call('listAuditEntries', {
      cookie: admin.cookie,
      query: { from: '1970-01-01T00:00:00.000Z', to: '9999-12-31T23:59:59Z' },
    })
    expect(earliest.status).toBe(200)
  })
})

describe('GET /api/ops/v1/audit/{auditId}', () => {
  it('shows the row through the safe summary, never the raw before and after', async () => {
    const row = await write({
      actor: { type: 'operator', id: admin.id },
      action: 'outbox.event.requeued',
      entity: { type: 'outbox_event', id: crypto.randomUUID() },
      severity: 'high',
      trigger: 'api',
      before: {
        status: 'dead',
        lastError: 'error: invalid input for user jordan@example.org',
      },
      after: {
        status: 'pending',
        note: 'FIX_RELEASED',
        provider: { raw: 'what the provider said' },
      },
    })

    const response = await call('getAuditEntry', {
      cookie: admin.cookie,
      params: { auditId: row.id.toString() },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as AuditEntryBody
    expect(body).toMatchObject({
      id: row.id.toString(),
      action: 'outbox.event.requeued',
      severity: 'high',
      trigger: 'api',
      actor: { type: 'operator', id: admin.id, name: admin.name },
      changes: [
        { field: 'status', label: 'Status', before: 'dead', after: 'pending' },
        { field: 'note', label: 'Note', before: null, after: 'FIX_RELEASED' },
      ],
    })
    const text = JSON.stringify(body)
    expect(text).not.toContain('jordan@example.org')
    expect(text).not.toContain('what the provider said')
  })

  it('answers 404 for a row that does not exist, and 422 for an id that is not one', async () => {
    for (const auditId of ['999999999', '9999999999999999999']) {
      const response = await call('getAuditEntry', {
        cookie: admin.cookie,
        params: { auditId },
      })
      expect(response.status, auditId).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    for (const auditId of ['abc', '0', '-1']) {
      const response = await call('getAuditEntry', {
        cookie: admin.cookie,
        params: { auditId },
      })
      expect(response.status, auditId).toBe(422)
    }
  })
})

describe('an auditor', () => {
  it('reads every outbox, switch, ledger and audit route, and changes nothing', async () => {
    const auditor = await person(['auditor'])
    // Even with fresh codes for both scopes
    await verify(auditor, 'ops:outbox:switch')

    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 10_00n)
    const { eventId } = await append(t.db, {
      aggregateType: 'transfer',
      aggregateId: crypto.randomUUID(),
      type: 'example.noop',
      key: 'k',
    })
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, eventId))
    const journals = (await (
      await call('listJournals', { cookie: auditor.cookie })
    ).json()) as { journals: { id: string }[] }
    const row = await write({ action: 'transfers.transfer.created' })

    for (const [operationId, params] of [
      ['getOutboxSummary', {}],
      ['listOutboxEvents', {}],
      ['getOutboxEvent', { eventId }],
      ['listOutboxSwitches', {}],
      ['getLedgerHealth', {}],
      ['listJournals', {}],
      ['getJournal', { journalId: journals.journals[0].id }],
      ['listAuditEntries', {}],
      ['getAuditEntry', { auditId: row.id.toString() }],
    ] as const) {
      const response = await call(operationId, {
        cookie: auditor.cookie,
        params,
      })
      expect(response.status, operationId).toBe(200)
    }

    // The event says why there is no button
    const event = (await (
      await call('getOutboxEvent', {
        cookie: auditor.cookie,
        params: { eventId },
      })
    ).json()) as components['schemas']['OutboxEvent']
    expect(event.actions.requeue).toMatchObject({
      allowed: false,
      reason: 'OUTBOX_MANAGE_NOT_PERMITTED',
    })
    expect(event.auditTrail).not.toBeNull()

    const request = {
      params: { eventId },
      body: { note: 'FIX_RELEASED', expectedVersion: 33 * 4 + 3 + 1 },
    }
    await verify(auditor, 'ops:outbox:requeue', request)
    const requeue = await call('requeueOutboxEvent', {
      cookie: auditor.cookie,
      ...request,
    })
    expect(requeue.status).toBe(403)
    expect((await problemOf(requeue)).code).toBe('FORBIDDEN')

    const stop = await call('setOutboxSwitch', {
      cookie: auditor.cookie,
      params: { key: OUTBOX_PAUSED_SWITCH },
      body: { value: true, note: 'PLANNED_WORK', expectedVersion: 0 },
    })
    expect(stop.status).toBe(403)
    expect((await problemOf(stop)).code).toBe('FORBIDDEN')

    const [after] = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, eventId))
    expect(after.status).toBe('dead')
    // The seed writes the emergency stop, off, and nobody changed it
    const [stopRow] = await t.db
      .select()
      .from(systemSwitches)
      .where(eq(systemSwitches.key, OUTBOX_PAUSED_SWITCH))
    expect(stopRow).toMatchObject({ value: false, version: 1 })
  })
})

describe('a member of staff who is also a customer', () => {
  /** What one customer has: an application, an event, journals, rows. */
  interface Records {
    customerId: string
    applicationId: string
    eventId: string
    reference: string
    journalIds: string[]
    rowIds: string[]
    /**
     * One record of every other kind that belongs to a customer, each
     * with an audit row and an outbox event about it.
     */
    others: { type: string; id: string; eventId: string; rowId: string }[]
  }

  let staff: Person
  let own: Records
  let other: Records

  /** Records of one customer, and audit rows about each of them. */
  async function recordsOf(customerId: string): Promise<Records> {
    const [application] = await t.db
      .insert(kycApplications)
      .values({
        customerId,
        state: 'rejected',
        residenceCountry: 'PT',
        employmentStatus: 'employed',
        sourceOfFunds: 'salary',
        politicallyExposed: false,
        submissions: 1,
        decidedAt: new Date(),
        outcomeReason: 'SUSPECTED_FRAUD',
      })
      .returning()
    const { eventId } = await append(t.db, {
      aggregateType: 'kyc_application',
      aggregateId: application.id,
      type: 'kyc_application.check_due',
      key: crypto.randomUUID(),
      payload: { applicationId: application.id },
    })
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, eventId))
    const funding = await fundTestCustomer(t, customerId, 10_00n)
    const journals = await t.db
      .select({ id: ledgerJournals.id, reference: ledgerJournals.reference })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.reference, funding))
    const rows = [
      await write({
        action: 'onboarding.application.decided',
        actor: { type: 'operator', id: admin.id },
        entity: { type: 'kyc_application', id: application.id },
        after: { state: 'rejected', outcomeReason: 'SUSPECTED_FRAUD' },
      }),
      await write({
        action: 'customers.customer.status_changed',
        entity: { type: 'customer', id: customerId },
        after: { status: 'closed' },
      }),
      await write({
        action: 'outbox.event.dead',
        entity: { type: 'outbox_event', id: eventId },
        after: { status: 'dead', attempts: 33 },
      }),
      // A row about something else that keeps the customer's id
      await write({
        action: 'auth.step_up.bypassed',
        entity: { type: 'api_operation', id: 'createWithdrawal' },
        after: { customerId },
      }),
    ]
    return {
      customerId,
      applicationId: application.id,
      eventId,
      reference: journals[0].reference,
      journalIds: journals.map((journal) => journal.id),
      rowIds: rows.map((row) => row.id.toString()),
      others: await otherRecordsOf(customerId, journals[0].id),
    }
  }

  /**
   * A transfer, an order, a conversion, a hold, an address, the ledger
   * account and a journal of one customer, each with an audit row and an outbox event
   * about it, so a wrong table in any branch of the rule shows.
   */
  async function otherRecordsOf(customerId: string, journalId: string) {
    const [transfer] = await t.db
      .insert(transfers)
      .values({
        customerId,
        kind: 'deposit',
        rail: 'bank',
        asset: 'USD',
        amount: 25_00n,
        state: 'pending',
        fundingSourceId: 'fs_demo_checking',
      })
      .returning({ id: transfers.id })
    const [order] = await t.db
      .insert(orders)
      .values({
        customerId,
        symbol: 'NOVA',
        side: 'sell',
        type: 'market',
        quantity: 1n,
        quotePrice: 100n,
        worstPrice: 95n,
        state: 'submitted',
        providerRef: `broker_${crypto.randomUUID()}`,
        nextAttemptAt: new Date(),
      })
      .returning({ id: orders.id })
    const [conversion] = await t.db
      .insert(conversions)
      .values({
        customerId,
        direction: 'mint',
        usdAmount: 50_00n,
        state: 'submitted',
        providerRef: `issuer_${crypto.randomUUID()}`,
        pollingSince: new Date(),
        nextAttemptAt: new Date(),
      })
      .returning({ id: conversions.id })
    const [hold] = await t.db
      .insert(screeningHolds)
      .values({
        subjectType: 'transfer',
        subjectId: crypto.randomUUID(),
        customerId,
        reason: 'SCREENING_AMOUNT_LIMIT',
        direction: 'out',
        asset: 'USD',
        amount: 12_500_00n,
      })
      .returning({ id: screeningHolds.id })
    const [destination] = await t.db
      .insert(withdrawalDestinations)
      .values({
        customerId,
        kind: 'chain_address',
        label: 'Test wallet',
        address: `0x${crypto.randomUUID().replaceAll('-', '')}00000000`,
        usableAfter: new Date(),
      })
      .returning({ id: withdrawalDestinations.id })
    const [account] = await t.db
      .select({ id: ledgerAccounts.id })
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.code, customerAccountCode(customerId)))

    const records = [
      ['transfer', transfer.id],
      ['order', order.id],
      ['conversion', conversion.id],
      ['screening_hold', hold.id],
      ['withdrawal_destination', destination.id],
      ['ledger_account', account.id],
      ['ledger_journal', journalId],
    ] as const
    const made = []
    for (const [type, id] of records) {
      const { eventId } = await append(t.db, {
        aggregateType: type,
        aggregateId: id,
        type: `${type}.test_event`,
        key: crypto.randomUUID(),
        payload: {},
      })
      const row = await write({
        action: 'transfers.transfer.created',
        entity: { type, id },
      })
      made.push({ type, id, eventId, rowId: row.id.toString() })
    }
    return made
  }

  beforeAll(async () => {
    staff = await person(['customer', 'ops_admin'])
    const customer = await customerOfUser(t.db, staff.id)
    if (!customer) throw new Error('The customer role opens a customer')
    own = await recordsOf(customer.id)
    other = await recordsOf((await createTestCustomer(t)).id)
  })

  const json = async <T>(response: Response) => {
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }

  it('does not find the rows about their own records in the audit log', async () => {
    const page = await list({ limit: '100' }, staff)
    const ids = page.entries.map((entry) => entry.id)
    for (const id of other.rowIds) expect(ids).toContain(id)
    for (const id of own.rowIds) expect(ids).not.toContain(id)
    // A row about each other kind of record, filtered on it as well
    for (const record of other.others) {
      expect(ids, record.type).toContain(record.rowId)
      expect(
        (await list({ targetId: record.id }, staff)).entries.map((e) => e.id),
        record.type
      ).toEqual([record.rowId])
    }
    for (const record of own.others) {
      expect(ids, record.type).not.toContain(record.rowId)
      expect(
        (await list({ targetId: record.id }, staff)).entries,
        record.type
      ).toEqual([])
    }

    // Not by filtering on the record either
    expect(
      (await list({ targetId: own.applicationId }, staff)).entries
    ).toEqual([])
    expect(
      (await list({ targetId: other.applicationId }, staff)).entries
    ).toHaveLength(1)
    // Someone else sees them
    expect(
      (await list({ targetId: own.applicationId }, admin)).entries
    ).toHaveLength(1)

    for (const id of own.rowIds) {
      const response = await call('getAuditEntry', {
        cookie: staff.cookie,
        params: { auditId: id },
      })
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    const response = await call('getAuditEntry', {
      cookie: staff.cookie,
      params: { auditId: other.rowIds[0] },
    })
    expect(response.status).toBe(200)
  })

  it('does not find the outbox events of their own records', async () => {
    type Events = { events: { eventId: string }[] }
    const events = async (aggregateId: string) =>
      (
        await json<Events>(
          await call('listOutboxEvents', {
            cookie: staff.cookie,
            query: { status: 'all', aggregateId },
          })
        )
      ).events.map((event) => event.eventId)
    expect(await events(own.applicationId)).toEqual([])
    expect(await events(other.applicationId)).toEqual([other.eventId])
    for (const record of own.others) {
      expect(await events(record.id), record.type).toEqual([])
    }
    for (const record of other.others) {
      expect(await events(record.id), record.type).toEqual([record.eventId])
    }

    // The counts leave it out too
    type Summary = components['schemas']['OutboxSummary']
    const dead = async (who: Person) =>
      (
        await json<Summary>(
          await call('getOutboxSummary', { cookie: who.cookie })
        )
      ).counts.dead
    expect((await dead(admin)) - (await dead(staff))).toBe(1)

    const detail = await call('getOutboxEvent', {
      cookie: staff.cookie,
      params: { eventId: own.eventId },
    })
    expect(detail.status).toBe(404)
    expect((await problemOf(detail)).code).toBe('NOT_FOUND')

    const request = {
      params: { eventId: own.eventId },
      body: { note: 'FIX_RELEASED', expectedVersion: 33 * 4 + 3 + 1 },
    }
    await verify(staff, 'ops:outbox:requeue', request)
    const requeue = await call('requeueOutboxEvent', {
      cookie: staff.cookie,
      ...request,
    })
    expect(requeue.status).toBe(404)
    expect((await problemOf(requeue)).code).toBe('NOT_FOUND')
    const [event] = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, own.eventId))
    expect(event.status).toBe('dead')
  })

  it('does not find the journals of their own account', async () => {
    type Journals = { journals: { id: string }[] }
    const journals = async (query: Record<string, string>) =>
      (
        await json<Journals>(
          await call('listJournals', { cookie: staff.cookie, query })
        )
      ).journals.map((journal) => journal.id)
    expect(await journals({ reference: own.reference })).toEqual([])
    expect((await journals({ reference: other.reference })).sort()).toEqual(
      [...other.journalIds].sort()
    )
    expect(
      await journals({ account: `cust:${own.customerId}`, limit: '100' })
    ).toEqual([])
    const all = await journals({ limit: '100' })
    for (const id of own.journalIds) expect(all).not.toContain(id)
    for (const id of other.journalIds) expect(all).toContain(id)

    for (const journalId of own.journalIds) {
      const response = await call('getJournal', {
        cookie: staff.cookie,
        params: { journalId },
      })
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    const response = await call('getJournal', {
      cookie: staff.cookie,
      params: { journalId: other.journalIds[0] },
    })
    expect(response.status).toBe(200)
  })
})
