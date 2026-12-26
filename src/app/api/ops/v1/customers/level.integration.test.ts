import { and, eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import type { LimitLevel } from '~domain/limits/levels'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import {
  approvalRequests,
  auditLog,
  customerLevels,
  customers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { createWithdrawal } from '~server/transfers/create'
import { fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { pgError } from '~test/setup/pg-error'
import { createCallers, refusalOf, type Person } from '~test/support/callers'
import { doneOrWaitingOnLock } from '~test/support/lock-wait'

import { POST as approve } from '../approvals/[approvalId]/approve/route'
import { GET as getApproval } from '../approvals/[approvalId]/route'
import { POST as changeLevel } from './[customerId]/level/route'
import { GET as getLimits } from './[customerId]/limits/route'

// How staff change what a customer may move, through the routes.

type CustomerLimits = components['schemas']['CustomerLimits']
type Approval = components['schemas']['Approval']

const DAY = 24 * 3_600_000

let t: TestDb
let clock = new Date()
let from: string | null = null
const callers = createCallers(
  () => t,
  () => clock
)
const { call, callWithCode, giveCode } = callers

let morgan: Person
let avery: Person
let riley: Person
let quinn: Person

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: callers.auth,
    stepUpEnforcement: 'on',
    get secondApprovalFrom() {
      return from
    },
    now: () => clock,
  })
  morgan = await callers.staff('Morgan Lee', ['ops_admin'])
  avery = await callers.staff('Avery Hart', ['ops_admin'])
  riley = await callers.staff('Riley Chen', ['ops_reviewer'])
  quinn = await callers.staff('Quinn Abbot', ['auditor'])
})
beforeEach(() => {
  from = null
})
afterEach(() => {
  // A minute of its own for each test, and so its own rate limits
  clock = new Date(clock.getTime() + 61_000)
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

/** A customer whose checks passed so many days ago. */
async function customerOf(days: number) {
  const jordan = await callers.customer()
  await t.db
    .update(customers)
    .set({ verifiedAt: new Date(clock.getTime() - days * DAY) })
    .where(eq(customers.id, jordan.customerId))
  return jordan
}

const view = async (who: Person, customerId: string) => {
  const response = await call(getLimits, who, { params: { customerId } })
  expect(response.status).toBe(200)
  return (await response.json()) as CustomerLimits
}

const ask = (
  customerId: string,
  to: LimitLevel,
  expectedVersion = 0,
  note = to === 'new' ? 'UNUSUAL_ACTIVITY' : 'FUNDS_CONFIRMED'
) => ({ params: { customerId }, body: { to, note, expectedVersion } })

const setLevelOf = async (customerId: string) =>
  (
    await t.db
      .select()
      .from(customerLevels)
      .where(eq(customerLevels.customerId, customerId))
  )[0]

const changesOf = (customerId: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityId, customerId),
        eq(auditLog.action, 'customers.customer.level_changed')
      )
    )

const pendingFor = async (customerId: string) =>
  (
    await t.db
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.subjectId, customerId),
          eq(approvalRequests.state, 'pending')
        )
      )
  )[0]

const decision = ({ id, version }: { id: string; version: number }) => ({
  params: { approvalId: id },
  body: { expectedVersion: version },
})

describe('reading the limits of a customer', () => {
  it('shows staff what the customer sees, and which levels each of them may choose', async () => {
    const jordan = await customerOf(10)
    const seen = await view(morgan, jordan.customerId)
    expect(seen).toMatchObject({
      customerId: jordan.customerId,
      level: 'new',
      nextLevel: { level: 'standard' },
      withdrawal: { day: { limit: '2000.00', used: '0.00' } },
      set: null,
      actions: {
        new: { allowed: false, reason: 'LEVEL_UNCHANGED' },
        standard: { allowed: true },
        raised: { allowed: true },
      },
      approval: { needed: false, because: null, pending: null },
      version: 0,
    })
    for (const reader of [riley, quinn]) {
      expect((await view(reader, jordan.customerId)).actions).toMatchObject({
        standard: { allowed: false, reason: 'LEVEL_CHANGE_NOT_PERMITTED' },
        raised: { allowed: false, reason: 'LEVEL_CHANGE_NOT_PERMITTED' },
      })
    }
  })

  it('says nothing of a customer who is not there, or who is the person asking', async () => {
    const dana = await customerOf(10)
    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: dana.id,
        roles: ['customer', 'ops_admin'],
        grantedBy: 'test',
      })
    )
    for (const customerId of [dana.customerId, crypto.randomUUID()]) {
      const params = { customerId }
      expect(
        await refusalOf(await call(getLimits, dana, { params }))
      ).toMatchObject({ status: 404, code: 'NOT_FOUND' })
      expect(
        await refusalOf(
          await callWithCode(changeLevel, dana, ask(customerId, 'standard'))
        )
      ).toMatchObject({ status: 404, code: 'NOT_FOUND' })
    }
    expect(await setLevelOf(dana.customerId)).toBeUndefined()
  })
})

describe('changing a level', () => {
  it('needs a code for this customer and this level, and is written down', async () => {
    const jordan = await customerOf(10)
    const request = ask(jordan.customerId, 'standard')
    expect(
      await refusalOf(await call(changeLevel, morgan, request))
    ).toMatchObject({
      status: 403,
      code: 'STEP_UP_REQUIRED',
      scope: 'ops:limits:change',
    })
    // A code for another level, or for another customer, is for that
    const sam = await customerOf(10)
    await giveCode(changeLevel, morgan, ask(jordan.customerId, 'raised'))
    await giveCode(changeLevel, morgan, ask(sam.customerId, 'standard'))
    expect((await call(changeLevel, morgan, request)).status).toBe(403)

    const changed = await callWithCode(changeLevel, morgan, request)
    expect(changed.status).toBe(200)
    expect(await changed.json()).toMatchObject({
      level: 'standard',
      nextLevel: null,
      withdrawal: { day: { limit: '10000.00' } },
      set: {
        level: 'standard',
        noteLabel: 'Income or funds confirmed',
        by: { id: morgan.id, name: 'Morgan Lee' },
      },
      version: 1,
    })
    expect(await changesOf(jordan.customerId)).toEqual([
      expect.objectContaining({
        actorId: morgan.id,
        severity: 'high',
        before: { level: 'new' },
        after: { level: 'standard', note: 'FUNDS_CONFIRMED' },
      }),
    ])
  })

  it('refuses who may not, the level they are on, a note that does not fit and a version that is old', async () => {
    const jordan = await customerOf(100)
    const id = jordan.customerId
    const refused = async (who: Person, request: ReturnType<typeof ask>) => {
      const { status, code } = await refusalOf(
        await callWithCode(changeLevel, who, request)
      )
      return `${status} ${code}`
    }
    expect(await refused(riley, ask(id, 'raised'))).toBe('403 FORBIDDEN')
    expect(await refused(quinn, ask(id, 'new'))).toBe('403 FORBIDDEN')
    expect(await refused(morgan, ask(id, 'standard'))).toBe(
      '409 LEVEL_UNCHANGED'
    )
    // That the customer asked is no reason to let more through
    expect(
      await refused(morgan, ask(id, 'raised', 0, 'CUSTOMER_REQUEST'))
    ).toBe('422 VALIDATION_FAILED')
    expect(await setLevelOf(id)).toBeUndefined()

    expect(
      (await callWithCode(changeLevel, morgan, ask(id, 'raised'))).status
    ).toBe(200)
    // Avery still looks at the page of before
    expect(await refused(avery, ask(id, 'new'))).toBe('409 STALE_RECORD')
    expect((await setLevelOf(id)).level).toBe('raised')
    expect(await changesOf(id)).toHaveLength(1)
  })

  it('counts from the next withdrawal on, also downwards', async () => {
    const jordan = await customerOf(100)
    const id = jordan.customerId
    await fundTestCustomer(t, id, 60_000_00n)
    const withdraw = (amount: bigint) =>
      withTx(t.db, (tx) =>
        createWithdrawal(tx, {
          customerId: id,
          amount,
          fundingSourceId: 'fs_demo_checking',
          actor: { type: 'user', id: jordan.id },
          now: clock,
        })
      )
    await withdraw(10_000_00n)
    await expect(withdraw(1_00n)).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
    })
    await callWithCode(changeLevel, morgan, ask(id, 'raised'))
    await withdraw(10_000_00n)
    // 20,000 have left. On the lower level that is more than there is room for
    await callWithCode(changeLevel, morgan, ask(id, 'new', 1))
    await expect(withdraw(1_00n)).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
    })
    expect((await view(morgan, id)).withdrawal).toMatchObject({
      day: { limit: '2000.00', used: '20000.00' },
      room: { USD: { now: '0.00' } },
    })
  })

  it('waits for a withdrawal that is being asked for, which is on the level of before', async () => {
    const jordan = await customerOf(100)
    const id = jordan.customerId
    await fundTestCustomer(t, id, 60_000_00n)
    let changed = false
    let lowered: Promise<Response> | undefined
    await withTx(t.db, async (tx) => {
      await createWithdrawal(tx, {
        customerId: id,
        amount: 9_000_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: { type: 'user', id: jordan.id },
        now: clock,
      })
      lowered = callWithCode(changeLevel, morgan, ask(id, 'new')).finally(
        () => {
          changed = true
        }
      )
      await doneOrWaitingOnLock(t, () => changed)
      expect(changed).toBe(false)
    })
    expect(await (await lowered!).json()).toMatchObject({
      level: 'new',
      withdrawal: { day: { limit: '2000.00', used: '9000.00' } },
    })
  })
})

describe('a raise, while a second person is asked for', () => {
  it('changes nothing until another person approves it', async () => {
    from = '1000'
    const jordan = await customerOf(100)
    const id = jordan.customerId
    const asked = await callWithCode(changeLevel, morgan, ask(id, 'raised'))
    expect(asked.status).toBe(202)
    const waiting = await pendingFor(id)
    expect(await asked.json()).toMatchObject({
      level: 'standard',
      set: null,
      approval: { needed: true, pending: { id: waiting.id } },
      version: 0,
    })
    expect(await changesOf(id)).toHaveLength(0)

    // What the second person reads before they decide
    const read = await call(getApproval, riley, {
      params: { approvalId: waiting.id },
    })
    expect((await read.json()) as Approval).toMatchObject({
      action: 'level.raise',
      title: 'Raise the limits of a customer',
      effect:
        'The level changes from Standard to Raised. Up to $50,000.00 may then leave in 24 hours, and $250,000.00 in 30 days.',
      noteLabel: 'Income or funds confirmed',
      because: null,
      asset: null,
      amount: null,
    })
    expect(
      await refusalOf(await callWithCode(approve, morgan, decision(waiting)))
    ).toMatchObject({ status: 403, code: 'APPROVAL_OWN_REQUEST' })
    // And the customer cannot, if they work here too
    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: jordan.id,
        roles: ['customer', 'ops_reviewer'],
        grantedBy: 'test',
      })
    )
    expect(
      (await callWithCode(approve, jordan, decision(waiting))).status
    ).toBe(404)
    expect(await setLevelOf(id)).toBeUndefined()

    expect((await callWithCode(approve, riley, decision(waiting))).status).toBe(
      200
    )
    expect(await setLevelOf(id)).toMatchObject({
      level: 'raised',
      note: 'FUNDS_CONFIRMED',
      setBy: riley.id,
      version: 1,
    })
    expect(await changesOf(id)).toEqual([
      expect.objectContaining({
        actorId: riley.id,
        before: { level: 'standard' },
        after: {
          level: 'raised',
          note: 'FUNDS_CONFIRMED',
          approvalId: waiting.id,
          requestedBy: morgan.id,
        },
      }),
    ])
  })

  it('needs one person for every other change', async () => {
    from = '0'
    const { customerId } = await customerOf(10)
    for (const [index, to] of (['standard', 'new'] as const).entries()) {
      const request = ask(customerId, to, index)
      expect((await callWithCode(changeLevel, morgan, request)).status).toBe(
        200
      )
    }
    expect(await pendingFor(customerId)).toBeUndefined()
  })

  it('is refused when the level changed after it was asked for', async () => {
    from = '1000'
    const { customerId } = await customerOf(100)
    await callWithCode(changeLevel, morgan, ask(customerId, 'raised'))
    const waiting = await pendingFor(customerId)
    // Somebody saw something odd meanwhile
    await callWithCode(changeLevel, avery, ask(customerId, 'new'))

    const { status, code } = await refusalOf(
      await callWithCode(approve, riley, decision(waiting))
    )
    expect({ status, code }).toEqual({
      status: 409,
      code: 'APPROVAL_SUBJECT_CHANGED',
    })
    expect((await setLevelOf(customerId)).level).toBe('new')
  })
})

describe('Postgres', () => {
  it('refuses a level and a note that are not on the lists, and a second row', async () => {
    const { customerId } = await customerOf(100)
    const row = {
      customerId,
      level: 'raised' as LimitLevel,
      note: 'FUNDS_CONFIRMED' as const,
      setBy: 'test',
      setAt: clock,
    }
    const write = (changes: object) =>
      pgError(t.db.insert(customerLevels).values({ ...row, ...changes }))
    expect(await write({ level: 'endless' })).toMatchObject({
      constraint: 'customer_levels_level_check',
    })
    expect(await write({ note: 'A_FRIEND' })).toMatchObject({
      constraint: 'customer_levels_note_check',
    })
    await t.db.insert(customerLevels).values(row)
    expect(await write({})).toMatchObject({
      constraint: 'customer_levels_pkey',
    })
  })
})
