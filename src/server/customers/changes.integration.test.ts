import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { CustomerStatus } from '~domain/customers/customer'
import { ACTIONS } from '~domain/eligibility/capabilities'
import { withTx } from '~server/db/client'
import { auditLog, customers } from '~server/db/schema'
import {
  capabilitiesOf,
  requireCapability,
} from '~server/eligibility/capabilities'
import { timelineOf } from '~server/transitions/record'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  CustomerNotFoundError,
  CustomerStatusChangeError,
  setCustomerStatus,
  verifyCustomer,
  type SetCustomerStatusInput,
  type VerifyCustomerInput,
} from './changes'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

const NOBODY = '00000000-0000-4000-8000-000000000000'
/** Ids no customer can have, as a route might pass them on. */
const NOT_IDS = [
  'not-a-uuid',
  '',
  `${NOBODY}0`,
  NOBODY.replace(/-/g, ''),
  'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz',
  "'; drop table customers; --",
]
const system = { type: 'system' } as const
const morgan = { type: 'operator', id: 'op_morgan' } as const

const verify = (
  input: Omit<VerifyCustomerInput, 'actor'> & {
    actor?: VerifyCustomerInput['actor']
  }
) => withTx(t.db, (tx) => verifyCustomer(tx, { actor: system, ...input }))

const setStatus = (
  input: Omit<SetCustomerStatusInput, 'actor'> & {
    actor?: SetCustomerStatusInput['actor']
  }
) => withTx(t.db, (tx) => setCustomerStatus(tx, { actor: morgan, ...input }))

const auditOf = (customerId: string, action: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, 'customer'),
        eq(auditLog.entityId, customerId),
        eq(auditLog.action, action)
      )
    )

/** The moves of a customer after the first, which opening it wrote. */
const movesOf = async (customerId: string) =>
  (await timelineOf(t.db, 'customer', customerId)).slice(1)

const rowOf = async (customerId: string) =>
  (await t.db.select().from(customers).where(eq(customers.id, customerId)))[0]

/** As much of a session as the eligibility rules read. */
const sessionOf = (userId: string) => ({
  user: {
    id: userId,
    email: `${userId}@example.org`,
    name: userId,
    twoFactorEnabled: true,
  },
})

const everyAction = (capability: unknown) =>
  Object.fromEntries(ACTIONS.map((action) => [action, capability]))

describe('verifyCustomer', () => {
  it('sets the time the identity checks passed, and returns the customer', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    const at = new Date('2026-03-01T10:00:00.000Z')

    const verified = await verify({ customerId: customer.id, at })

    expect(verified).toMatchObject({
      id: customer.id,
      status: 'active',
      verifiedAt: at,
    })
    expect(await rowOf(customer.id)).toEqual(verified)
    expect(verified.updatedAt.getTime()).toBeGreaterThanOrEqual(
      customer.updatedAt.getTime()
    )
  })

  it('uses the time of the call when it is given none', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    const before = Date.now()
    const verified = await verify({ customerId: customer.id })
    expect(verified.verifiedAt!.getTime()).toBeGreaterThanOrEqual(before)
    expect(verified.verifiedAt!.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('writes who verified and what changed to the audit log', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    const at = new Date('2026-03-01T10:00:00.000Z')

    await verify({
      customerId: customer.id,
      at,
      actor: morgan,
      requestId: 'req_verify_1',
    })

    expect(await auditOf(customer.id, 'customers.customer.verified')).toEqual([
      expect.objectContaining({
        actorType: 'operator',
        actorId: 'op_morgan',
        severity: 'medium',
        trigger: 'api',
        requestId: 'req_verify_1',
        before: { verifiedAt: null },
        after: { verifiedAt: at.toISOString() },
      }),
    ])
  })

  it('records background work as the system, unless told another trigger', async () => {
    const first = await createTestCustomer(t, { verified: false })
    await verify({ customerId: first.id })
    expect(
      (await auditOf(first.id, 'customers.customer.verified'))[0]
    ).toMatchObject({ actorType: 'system', actorId: null, trigger: 'system' })

    const second = await createTestCustomer(t, { verified: false })
    await verify({ customerId: second.id, trigger: 'webhook' })
    expect(
      (await auditOf(second.id, 'customers.customer.verified'))[0].trigger
    ).toBe('webhook')
  })

  it('keeps the first time on a second call, and writes nothing', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    const first = new Date('2026-03-01T10:00:00.000Z')
    const later = new Date('2026-04-01T10:00:00.000Z')

    const verified = await verify({ customerId: customer.id, at: first })
    const again = await verify({
      customerId: customer.id,
      at: later,
      actor: morgan,
    })

    expect(again).toEqual(verified)
    expect(again.verifiedAt).toEqual(first)
    expect(await rowOf(customer.id)).toEqual(verified)
    expect(
      await auditOf(customer.id, 'customers.customer.verified')
    ).toHaveLength(1)
  })

  it('makes one verification of many calls at the same moment', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    const times = Array.from(
      { length: 8 },
      (_, index) => new Date(Date.UTC(2026, 2, 1, 10, index))
    )

    const results = await Promise.all(
      times.map((at) => verify({ customerId: customer.id, at }))
    )

    // Everyone is handed the same customer, with the one time that won
    const stored = await rowOf(customer.id)
    for (const result of results) expect(result).toEqual(stored)
    expect(times.map((at) => at.getTime())).toContain(
      stored.verifiedAt!.getTime()
    )
    expect(
      await auditOf(customer.id, 'customers.customer.verified')
    ).toHaveLength(1)
  })

  it('flips what the customer may do', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    const session = sessionOf(customer.userId)
    expect(await capabilitiesOf(t.db, session)).toEqual(
      everyAction({ allowed: false, reason: 'IDENTITY_NOT_VERIFIED' })
    )
    await expect(
      requireCapability(t.db, session, 'deposit')
    ).rejects.toMatchObject({ status: 403, code: 'IDENTITY_NOT_VERIFIED' })

    await verify({ customerId: customer.id })

    expect(await capabilitiesOf(t.db, session)).toEqual(
      everyAction({ allowed: true })
    )
    await expect(
      requireCapability(t.db, session, 'deposit')
    ).resolves.toMatchObject({ id: customer.id })
  })

  it('leaves the status as it is', async () => {
    const customer = await createTestCustomer(t, {
      verified: false,
      status: 'restricted',
    })
    expect((await verify({ customerId: customer.id })).status).toBe(
      'restricted'
    )
  })

  it("records a verification asked for in capitals under the customer's own id", async () => {
    const customer = await createTestCustomer(t, { verified: false })
    await verify({ customerId: customer.id.toUpperCase() })
    expect(
      await auditOf(customer.id, 'customers.customer.verified')
    ).toHaveLength(1)
  })

  it('refuses a customer that does not exist', async () => {
    const attempt = verify({ customerId: NOBODY })
    await expect(attempt).rejects.toBeInstanceOf(CustomerNotFoundError)
    await expect(attempt).rejects.toMatchObject({ customerId: NOBODY })
  })

  it.each(NOT_IDS)(
    'refuses %j as a customer that does not exist, and leaves the transaction usable',
    async (customerId) => {
      const after = await withTx(t.db, async (tx) => {
        await expect(
          verifyCustomer(tx, { customerId, actor: system })
        ).rejects.toMatchObject({ name: 'CustomerNotFoundError', customerId })
        // A database error would have aborted the transaction
        return (await tx.execute(sql`select 1 as one`)).rows
      })
      expect(after).toEqual([{ one: 1 }])
    }
  )

  it('is undone, audit row and all, when its transaction fails', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    await expect(
      withTx(t.db, async (tx) => {
        await verifyCustomer(tx, { customerId: customer.id, actor: system })
        throw new Error('the rest of the handler failed')
      })
    ).rejects.toThrow('the rest of the handler failed')

    expect((await rowOf(customer.id)).verifiedAt).toBeNull()
    expect(
      await auditOf(customer.id, 'customers.customer.verified')
    ).toHaveLength(0)
  })
})

describe('setCustomerStatus', () => {
  it('restricts an account, and writes the status before and after', async () => {
    const customer = await createTestCustomer(t)

    const restricted = await setStatus({
      customerId: customer.id,
      status: 'restricted',
      reason: 'SCREENING_HIT',
      requestId: 'req_status_1',
    })

    expect(restricted).toMatchObject({
      id: customer.id,
      status: 'restricted',
      verifiedAt: customer.verifiedAt,
    })
    expect(await rowOf(customer.id)).toEqual(restricted)
    expect(
      await auditOf(customer.id, 'customers.customer.status_changed')
    ).toEqual([
      expect.objectContaining({
        actorType: 'operator',
        actorId: 'op_morgan',
        severity: 'critical',
        trigger: 'api',
        requestId: 'req_status_1',
        before: { status: 'active' },
        after: { status: 'restricted', reason: 'SCREENING_HIT' },
      }),
    ])
  })

  it('counts every restriction on the row, and nothing else', async () => {
    const { id: customerId, freezes } = await createTestCustomer(t)
    expect(freezes).toBe(0)
    const counts = []
    for (const status of [
      'restricted',
      'restricted',
      'active',
      'restricted',
      'closed',
    ] as const) {
      counts.push((await setStatus({ customerId, status })).freezes)
    }
    expect(counts).toEqual([1, 1, 1, 2, 2])
  })

  it('marks what lets money leave again as critical too, and an end as high', async () => {
    const { id: customerId } = await createTestCustomer(t)
    for (const status of ['restricted', 'active', 'closed'] as const) {
      await setStatus({ customerId, status })
    }
    const rows = await auditOf(customerId, 'customers.customer.status_changed')
    expect(rows.map(({ severity }) => severity)).toEqual([
      'critical',
      'critical',
      'high',
    ])
  })

  it('writes the move to the transitions log, with its reason, actor and request', async () => {
    const customer = await createTestCustomer(t)

    await setStatus({
      customerId: customer.id,
      status: 'restricted',
      reason: 'SCREENING_HIT',
      requestId: 'req_status_move',
    })
    await setStatus({
      customerId: customer.id,
      status: 'active',
      actor: system,
    })

    expect(await movesOf(customer.id)).toEqual([
      expect.objectContaining({
        aggregateType: 'customer',
        aggregateId: customer.id,
        fromState: 'active',
        toState: 'restricted',
        reason: 'SCREENING_HIT',
        actorType: 'operator',
        actorId: 'op_morgan',
        requestId: 'req_status_move',
      }),
      expect.objectContaining({
        fromState: 'restricted',
        toState: 'active',
        reason: null,
        actorType: 'system',
        actorId: null,
        requestId: null,
      }),
    ])
  })

  it('writes no move when the status stays, is refused, or rolls back', async () => {
    const customer = await createTestCustomer(t)
    await setStatus({ customerId: customer.id, status: 'active' })
    await setStatus({ customerId: customer.id, status: 'closed' })
    await expect(
      setStatus({ customerId: customer.id, status: 'active' })
    ).rejects.toBeInstanceOf(CustomerStatusChangeError)

    const other = await createTestCustomer(t)
    await expect(
      withTx(t.db, async (tx) => {
        await setCustomerStatus(tx, {
          customerId: other.id,
          status: 'restricted',
          actor: morgan,
        })
        throw new Error('the rest of the route failed')
      })
    ).rejects.toThrow('the rest of the route failed')

    expect(
      (await movesOf(customer.id)).map((move) => [move.fromState, move.toState])
    ).toEqual([['active', 'closed']])
    expect(await movesOf(other.id)).toEqual([])
  })

  it('records a change without a reason, and one made by the system', async () => {
    const customer = await createTestCustomer(t)
    await setStatus({
      customerId: customer.id,
      status: 'restricted',
      actor: system,
    })
    expect(
      (await auditOf(customer.id, 'customers.customer.status_changed'))[0]
    ).toMatchObject({
      actorType: 'system',
      trigger: 'system',
      after: { status: 'restricted', reason: null },
    })
  })

  it('flips what the customer may do, there and back', async () => {
    const customer = await createTestCustomer(t)
    const session = sessionOf(customer.userId)
    expect(await capabilitiesOf(t.db, session)).toEqual(
      everyAction({ allowed: true })
    )

    await setStatus({ customerId: customer.id, status: 'restricted' })
    expect(await capabilitiesOf(t.db, session)).toEqual(
      everyAction({ allowed: false, reason: 'ACCOUNT_RESTRICTED' })
    )
    await expect(
      requireCapability(t.db, session, 'withdraw')
    ).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_RESTRICTED' })

    await setStatus({ customerId: customer.id, status: 'active' })
    expect(await capabilitiesOf(t.db, session)).toEqual(
      everyAction({ allowed: true })
    )

    await setStatus({ customerId: customer.id, status: 'closed' })
    expect(await capabilitiesOf(t.db, session)).toEqual(
      everyAction({ allowed: false, reason: 'ACCOUNT_CLOSED' })
    )
    expect(
      (await auditOf(customer.id, 'customers.customer.status_changed')).map(
        (row) => [row.before, row.after]
      )
    ).toEqual([
      [{ status: 'active' }, { status: 'restricted', reason: null }],
      [{ status: 'restricted' }, { status: 'active', reason: null }],
      [{ status: 'active' }, { status: 'closed', reason: null }],
    ])
  })

  it.each<CustomerStatus>(['active', 'restricted'])(
    'refuses to take a closed account to %s, and writes nothing',
    async (status) => {
      const customer = await createTestCustomer(t, { status: 'closed' })

      const attempt = setStatus({ customerId: customer.id, status })

      await expect(attempt).rejects.toBeInstanceOf(CustomerStatusChangeError)
      await expect(attempt).rejects.toMatchObject({
        code: 'CUSTOMER_CLOSED',
        from: 'closed',
        to: status,
        message: expect.stringContaining('cannot be reopened'),
      })
      expect((await rowOf(customer.id)).status).toBe('closed')
      expect(
        await auditOf(customer.id, 'customers.customer.status_changed')
      ).toHaveLength(0)
    }
  )

  it.each<CustomerStatus>(['active', 'restricted', 'closed'])(
    'changes and writes nothing when the customer is already %s',
    async (status) => {
      const customer = await createTestCustomer(t, { status })
      const result = await setStatus({ customerId: customer.id, status })
      expect(result).toEqual(customer)
      expect(
        await auditOf(customer.id, 'customers.customer.status_changed')
      ).toHaveLength(0)
    }
  )

  it('refuses a reason that is not a code, before it touches the row', async () => {
    const customer = await createTestCustomer(t)
    for (const reason of ['The bank said no', 'screening_hit', '']) {
      await expect(
        setStatus({ customerId: customer.id, status: 'restricted', reason })
      ).rejects.toBeInstanceOf(RangeError)
    }
    expect((await rowOf(customer.id)).status).toBe('active')
  })

  it('refuses a customer that does not exist', async () => {
    await expect(
      setStatus({ customerId: NOBODY, status: 'restricted' })
    ).rejects.toBeInstanceOf(CustomerNotFoundError)
  })

  it.each(NOT_IDS)(
    'refuses %j as a customer that does not exist, and leaves the transaction usable',
    async (customerId) => {
      const after = await withTx(t.db, async (tx) => {
        await expect(
          setCustomerStatus(tx, {
            customerId,
            status: 'restricted',
            actor: morgan,
          })
        ).rejects.toMatchObject({ name: 'CustomerNotFoundError', customerId })
        return (await tx.execute(sql`select 1 as one`)).rows
      })
      expect(after).toEqual([{ one: 1 }])
    }
  )

  it('finds a customer whose id is written in capitals, and records the move under its own id', async () => {
    const customer = await createTestCustomer(t)
    const changed = await setStatus({
      customerId: customer.id.toUpperCase(),
      status: 'restricted',
    })
    expect(changed).toMatchObject({ id: customer.id, status: 'restricted' })
    expect(await movesOf(customer.id)).toEqual([
      expect.objectContaining({
        aggregateId: customer.id,
        toState: 'restricted',
      }),
    ])
    expect(
      await auditOf(customer.id, 'customers.customer.status_changed')
    ).toHaveLength(1)
  })

  it('is undone, audit row and all, when its transaction fails', async () => {
    const customer = await createTestCustomer(t)
    await expect(
      withTx(t.db, async (tx) => {
        await setCustomerStatus(tx, {
          customerId: customer.id,
          status: 'closed',
          actor: morgan,
        })
        throw new Error('the rest of the route failed')
      })
    ).rejects.toThrow('the rest of the route failed')

    expect((await rowOf(customer.id)).status).toBe('active')
    expect(
      await auditOf(customer.id, 'customers.customer.status_changed')
    ).toHaveLength(0)
  })

  it('waits for a write that has already been let through', async () => {
    const customer = await createTestCustomer(t)
    const session = sessionOf(customer.userId)
    let restricted = false

    const pending = await withTx(t.db, async (tx) => {
      // A withdrawal has passed the guard and is under way
      await requireCapability(tx, session, 'withdraw')

      const restrict = setStatus({
        customerId: customer.id,
        status: 'restricted',
      }).then(() => {
        restricted = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      // The restriction waits: the write finishes on the facts it checked
      expect(restricted).toBe(false)
      // In an object, so the transaction does not wait for the change
      return { restrict }
    })

    await pending.restrict
    expect(restricted).toBe(true)
    await expect(
      requireCapability(t.db, session, 'withdraw')
    ).rejects.toMatchObject({ code: 'ACCOUNT_RESTRICTED' })
  })

  it('makes one change of two that ask for the same status at once', async () => {
    const customer = await createTestCustomer(t)
    const results = await Promise.all([
      setStatus({ customerId: customer.id, status: 'restricted' }),
      setStatus({ customerId: customer.id, status: 'restricted' }),
    ])
    expect(results.map((result) => result.status)).toEqual([
      'restricted',
      'restricted',
    ])
    expect(
      await auditOf(customer.id, 'customers.customer.status_changed')
    ).toHaveLength(1)
    expect(await movesOf(customer.id)).toHaveLength(1)
  })
})
