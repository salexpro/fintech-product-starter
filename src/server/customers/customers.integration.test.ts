import { eq, sql } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Role } from '~domain/authz/roles'
import { customerAccountCode } from '~domain/ledger/accounts'
import { rolesOf, setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { migrationsFolder } from '~server/db/migrate'
import { customers, ledgerAccounts, userRoles } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { timelineOf } from '~server/transitions/record'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { customerOfUser, openCustomer } from './customers'
import { requireCustomer } from './require'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

let counter = 0
const newUserId = () => {
  counter += 1
  return `cust_user_${counter}_${Date.now()}`
}

const open = (userId: string) => withTx(t.db, (tx) => openCustomer(tx, userId))

const grant = (userId: string, roles: Role[]) =>
  withTx(t.db, (tx) => setRoles(tx, { userId, roles, grantedBy: 'test' }))

const customersOf = (userId: string) =>
  t.db.select().from(customers).where(eq(customers.userId, userId))

const movesOf = (customerId: string) => timelineOf(t.db, 'customer', customerId)

const accountsOf = (customerId: string) =>
  t.db
    .select()
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.code, customerAccountCode(customerId)))

describe('openCustomer', () => {
  it('creates the record and its ledger account', async () => {
    const userId = newUserId()
    const customer = await open(userId)

    expect(customer).toMatchObject({
      userId,
      status: 'active',
      verifiedAt: null,
    })
    expect(customer.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(customer.createdAt).toBeInstanceOf(Date)

    expect(await accountsOf(customer.id)).toEqual([
      expect.objectContaining({
        code: `cust:${customer.id}`,
        kind: 'customer',
        normalSide: 'credit',
        allowNegative: false,
      }),
    ])
  })

  it('writes the first move of the new customer to the transitions log, once', async () => {
    const userId = newUserId()
    const opened = await Promise.all(
      Array.from({ length: 4 }, () => open(userId))
    )
    await open(userId)

    expect(await movesOf(opened[0].id)).toEqual([
      expect.objectContaining({
        aggregateType: 'customer',
        aggregateId: opened[0].id,
        fromState: null,
        toState: 'active',
        reason: null,
        actorType: 'system',
        actorId: null,
      }),
    ])
  })

  it('writes no first move for a customer it did not make', async () => {
    const userId = newUserId()
    const [bare] = await t.db.insert(customers).values({ userId }).returning()
    await open(userId)
    expect(await movesOf(bare.id)).toEqual([])
  })

  it('returns the record that is there when it is called again', async () => {
    const userId = newUserId()
    const first = await open(userId)
    const second = await open(userId)

    expect(second).toEqual(first)
    expect(await customersOf(userId)).toHaveLength(1)
    expect(await accountsOf(first.id)).toHaveLength(1)
  })

  it('makes one customer and one account when many open at once', async () => {
    const userId = newUserId()
    const opened = await Promise.all(
      Array.from({ length: 8 }, () => open(userId))
    )

    expect(new Set(opened.map((customer) => customer.id)).size).toBe(1)
    expect(await customersOf(userId)).toHaveLength(1)
    expect(await accountsOf(opened[0].id)).toHaveLength(1)
  })

  it('opens the account of a customer that has none', async () => {
    const userId = newUserId()
    const [bare] = await t.db.insert(customers).values({ userId }).returning()
    expect(await accountsOf(bare.id)).toHaveLength(0)

    expect((await open(userId)).id).toBe(bare.id)
    expect(await accountsOf(bare.id)).toHaveLength(1)
  })

  it('leaves nothing behind when its transaction fails', async () => {
    const userId = newUserId()
    let customerId = ''
    await expect(
      withTx(t.db, async (tx) => {
        customerId = (await openCustomer(tx, userId)).id
        throw new Error('the grant failed')
      })
    ).rejects.toThrow('the grant failed')

    expect(await customersOf(userId)).toHaveLength(0)
    expect(await accountsOf(customerId)).toHaveLength(0)
  })

  it('refuses an empty user id', async () => {
    await expect(open('')).rejects.toBeInstanceOf(RangeError)
  })
})

describe('customerOfUser', () => {
  it('finds the customer of a user', async () => {
    const userId = newUserId()
    const customer = await open(userId)
    expect(await customerOfUser(t.db, userId)).toEqual(customer)
  })

  it('gives null for a user without one', async () => {
    expect(await customerOfUser(t.db, 'nobody')).toBeNull()
  })
})

describe('the customer role', () => {
  it('comes with a customer record and a ledger account', async () => {
    const userId = newUserId()
    await grant(userId, ['customer'])

    const customer = await customerOfUser(t.db, userId)
    expect(customer).toMatchObject({ status: 'active', verifiedAt: null })
    expect(await accountsOf(customer!.id)).toHaveLength(1)
  })

  it('comes with one first move, however often the role is given', async () => {
    const userId = newUserId()
    await Promise.all([
      grant(userId, ['customer']),
      grant(userId, ['customer']),
    ])
    await grant(userId, ['customer', 'auditor'])
    const customer = await customerOfUser(t.db, userId)
    expect(
      (await movesOf(customer!.id)).map((move) => [
        move.fromState,
        move.toState,
      ])
    ).toEqual([[null, 'active']])
  })

  it('makes one customer and one ledger account from two grants at once', async () => {
    const userId = newUserId()
    await Promise.all([
      grant(userId, ['customer']),
      grant(userId, ['customer']),
    ])

    const rows = await customersOf(userId)
    expect(rows).toHaveLength(1)
    expect(await accountsOf(rows[0].id)).toHaveLength(1)
    expect(await rolesOf(t.db, userId)).toEqual(['customer'])
  })

  it('holds for many grants at once, with other roles in the mix', async () => {
    const userId = newUserId()
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        grant(userId, index % 2 === 0 ? ['customer'] : ['customer', 'auditor'])
      )
    )

    const rows = await customersOf(userId)
    expect(rows).toHaveLength(1)
    expect(await accountsOf(rows[0].id)).toHaveLength(1)
  })

  it('does not make a customer of someone given another role', async () => {
    const userId = newUserId()
    await grant(userId, ['ops_reviewer', 'auditor'])
    expect(await customerOfUser(t.db, userId)).toBeNull()
  })

  it('keeps the customer when the role is taken away, and reuses it when it comes back', async () => {
    const userId = newUserId()
    await grant(userId, ['customer'])
    const before = await customerOfUser(t.db, userId)

    await grant(userId, [])
    expect(await rolesOf(t.db, userId)).toEqual([])
    expect(await customerOfUser(t.db, userId)).toEqual(before)

    await grant(userId, ['customer', 'auditor'])
    expect(await customerOfUser(t.db, userId)).toEqual(before)
    expect(await customersOf(userId)).toHaveLength(1)
  })

  it('repairs a missing record when the role is given again', async () => {
    const userId = newUserId()
    // A role from before customers existed: the row alone
    await t.db.insert(userRoles).values({ userId, role: 'customer' })
    expect(await customerOfUser(t.db, userId)).toBeNull()

    await grant(userId, ['customer'])
    expect(await customerOfUser(t.db, userId)).not.toBeNull()
  })

  it('gives neither the role nor the record when the grant rolls back', async () => {
    const userId = newUserId()
    await expect(
      withTx(t.db, async (tx) => {
        await setRoles(tx, { userId, roles: ['customer'], grantedBy: 'test' })
        throw new Error('the audit row failed')
      })
    ).rejects.toThrow('the audit row failed')

    expect(await rolesOf(t.db, userId)).toEqual([])
    expect(await customerOfUser(t.db, userId)).toBeNull()
  })
})

describe('requireCustomer', () => {
  const sessionOf = (id: string) => ({
    user: { id, email: `${id}@example.org`, name: id, twoFactorEnabled: false },
  })

  it('returns the customer of the signed-in user', async () => {
    const userId = newUserId()
    await grant(userId, ['customer'])
    const customer = (await customerOfUser(t.db, userId))!
    expect(await requireCustomer(t.db, sessionOf(userId))).toEqual(customer)
  })

  it('answers 403 for a record whose role was taken away, and lets them in again with it', async () => {
    const userId = newUserId()
    await grant(userId, ['customer'])
    await grant(userId, [])
    await expect(
      requireCustomer(t.db, sessionOf(userId))
    ).rejects.toMatchObject({
      status: 403,
      code: 'CUSTOMER_REQUIRED',
      // Worded for a person who had an account as for one who never did
      detail:
        'This is for customers, and your sign-in has no access to a customer account.',
    })
    await grant(userId, ['customer'])
    await expect(
      requireCustomer(t.db, sessionOf(userId))
    ).resolves.toMatchObject({ userId })
  })

  it('answers 403 with a stable code for a user without one', async () => {
    const attempt = requireCustomer(t.db, sessionOf(newUserId()))
    await expect(attempt).rejects.toBeInstanceOf(ApiProblem)
    await expect(attempt).rejects.toMatchObject({
      status: 403,
      code: 'CUSTOMER_REQUIRED',
    })
  })

  it('lets a closed customer through: what they may do is another question', async () => {
    const userId = newUserId()
    await grant(userId, ['customer'])
    const customer = (await customerOfUser(t.db, userId))!
    await t.db
      .update(customers)
      .set({ status: 'closed' })
      .where(eq(customers.id, customer.id))
    expect((await requireCustomer(t.db, sessionOf(userId))).status).toBe(
      'closed'
    )
  })
})

describe('customers in the database', () => {
  it('rejects a status the code does not know', async () => {
    const error = await pgError(
      t.db.execute(
        sql`INSERT INTO customers (user_id, status) VALUES (${newUserId()}, 'frozen')`
      )
    )
    expect(error.constraint).toBe('customers_status_check')
  })

  it('stamps updated_at on a change, and leaves created_at alone', async () => {
    const customer = await open(newUserId())
    await new Promise((resolve) => setTimeout(resolve, 20))

    const [changed] = await t.db
      .update(customers)
      .set({ verifiedAt: new Date() })
      .where(eq(customers.id, customer.id))
      .returning()

    expect(changed.updatedAt.getTime()).toBeGreaterThan(
      customer.updatedAt.getTime()
    )
    expect(changed.createdAt).toEqual(customer.createdAt)
  })

  it('rejects a second customer for one user', async () => {
    const userId = newUserId()
    await open(userId)
    const error = await pgError(t.db.insert(customers).values({ userId }))
    expect(error.code).toBe('23505')
    expect(error.constraint).toBe('customers_user_id_unique')
  })
})

describe('the backfill migration', () => {
  const statements = readFileSync(
    `${migrationsFolder}/0016_customers_backfill.sql`,
    'utf8'
  ).split('--> statement-breakpoint')

  const backfill = async () => {
    for (const statement of statements) await t.db.execute(sql.raw(statement))
  }

  it('gives a customer and an account to a role from before the table', async () => {
    const userId = newUserId()
    const staffId = newUserId()
    await t.db.insert(userRoles).values([
      { userId, role: 'customer' },
      { userId, role: 'auditor' },
      { userId: staffId, role: 'ops_admin' },
    ])

    await backfill()

    const rows = await customersOf(userId)
    expect(rows).toEqual([
      expect.objectContaining({ status: 'active', verifiedAt: null }),
    ])
    expect(await accountsOf(rows[0].id)).toEqual([
      expect.objectContaining({
        kind: 'customer',
        normalSide: 'credit',
        allowNegative: false,
        name: 'Customer',
      }),
    ])
    expect(await customerOfUser(t.db, staffId)).toBeNull()
  })

  it('changes nothing when it runs again', async () => {
    const userId = newUserId()
    await t.db.insert(userRoles).values({ userId, role: 'customer' })
    await backfill()
    const before = await customersOf(userId)
    const accounts = await t.db.select().from(ledgerAccounts)

    await backfill()

    expect(await customersOf(userId)).toEqual(before)
    expect(await t.db.select().from(ledgerAccounts)).toHaveLength(
      accounts.length
    )
  })

  it('writes the same account row as the code does', async () => {
    const viaCode = await open(newUserId())
    const userId = newUserId()
    await t.db.insert(userRoles).values({ userId, role: 'customer' })
    await backfill()
    const [viaSql] = await customersOf(userId)

    // What the two rows share: everything but their own id, code and time
    const rules = (row: typeof ledgerAccounts.$inferSelect) => ({
      kind: row.kind,
      normalSide: row.normalSide,
      allowNegative: row.allowNegative,
      name: row.name,
    })
    expect(rules((await accountsOf(viaSql.id))[0])).toEqual(
      rules((await accountsOf(viaCode.id))[0])
    )
  })
})

describe('the migration that writes the first moves', () => {
  const statements = readFileSync(
    `${migrationsFolder}/0019_customers_first_moves.sql`,
    'utf8'
  ).split('--> statement-breakpoint')

  const backfill = async () => {
    for (const statement of statements) await t.db.execute(sql.raw(statement))
  }

  /** A customer as the code before the rule made one: no moves at all. */
  const unlogged = async (status: 'active' | 'restricted' | 'closed') => {
    const [row] = await t.db
      .insert(customers)
      .values({
        userId: newUserId(),
        status,
        createdAt: new Date('2026-01-02T03:04:05Z'),
        updatedAt: new Date('2026-02-03T04:05:06Z'),
      })
      .returning()
    return row
  }

  const steps = async (customerId: string) =>
    (await movesOf(customerId)).map((move) => ({
      from: move.fromState,
      to: move.toState,
      at: move.createdAt.toISOString(),
      actor: move.actorType,
      detail: move.detail,
    }))

  it('gives a customer without moves its first one, dated when it was made', async () => {
    const customer = await unlogged('active')
    await backfill()
    expect(await steps(customer.id)).toEqual([
      {
        from: null,
        to: 'active',
        at: '2026-01-02T03:04:05.000Z',
        actor: 'system',
        detail: { backfilled: true },
      },
    ])
  })

  it('ends the timeline of a customer at the status it has', async () => {
    const restricted = await unlogged('restricted')
    const closed = await unlogged('closed')
    await backfill()
    for (const [customer, status] of [
      [restricted, 'restricted'],
      [closed, 'closed'],
    ] as const) {
      expect(await steps(customer.id)).toEqual([
        expect.objectContaining({ from: null, to: 'active' }),
        {
          from: 'active',
          to: status,
          at: '2026-02-03T04:05:06.000Z',
          actor: 'system',
          detail: { backfilled: true },
        },
      ])
    }
  })

  it('leaves a customer whose moves are logged alone, and changes nothing when it runs again', async () => {
    const logged = await open(newUserId())
    const customer = await unlogged('restricted')
    await backfill()
    const before = [await steps(logged.id), await steps(customer.id)]

    await backfill()

    expect([await steps(logged.id), await steps(customer.id)]).toEqual(before)
    expect(before[0]).toEqual([
      expect.objectContaining({ from: null, to: 'active', detail: {} }),
    ])
  })
})

describe('the migrations that count freezes and cut times to the millisecond', () => {
  it('counts one for an account that was restricted before, and keeps milliseconds', async () => {
    const restricted = await open(newUserId())
    const active = await open(newUserId())
    // As the code before it left them: the time from the database's clock
    await t.db.execute(sql`
      update customers set freezes = 0, created_at = '2026-01-02T03:04:05.678912Z'
       where id in (${restricted.id}, ${active.id})`)
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, restricted.id))

    // What was written by hand, without the trigger, which is there by now
    const updates = ['0067_customer_times', '0068_customer_freeze'].flatMap(
      (name) =>
        readFileSync(`${migrationsFolder}/${name}.sql`, 'utf8')
          .split('--> statement-breakpoint')
          .filter((statement) => /^UPDATE "customers"/m.test(statement))
    )
    expect(updates).toHaveLength(2)
    for (const update of updates) await t.db.execute(sql.raw(update))

    const { rows } = await t.pool.query<{ freezes: number; at: string }>(
      `select freezes, extract(microseconds from created_at)::int % 1000 as micros
         from customers where id = any($1) order by freezes`,
      [[restricted.id, active.id]]
    )
    expect(rows).toEqual([
      { freezes: 0, micros: 0 },
      { freezes: 1, micros: 0 },
    ])
  })
})

describe('the time a customer was opened', () => {
  it("comes from the app's clock, to the millisecond, as the list's cursor has it", async () => {
    const before = Date.now()
    const { id } = await open(newUserId())
    const { rows } = await t.pool.query<{ created_at: Date; micros: number }>(
      `select created_at, extract(microseconds from created_at)::int % 1000 as micros
         from customers where id = $1`,
      [id]
    )
    expect(rows[0].micros).toBe(0)
    expect(rows[0].created_at.getTime()).toBeGreaterThanOrEqual(before)
    expect(rows[0].created_at.getTime()).toBeLessThanOrEqual(Date.now())
  })
})
