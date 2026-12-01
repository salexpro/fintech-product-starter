import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { CustomerStatus } from '~domain/customers/customer'
import {
  ACTIONS,
  INELIGIBLE_REASON_COPY,
  type Action,
} from '~domain/eligibility/capabilities'
import type { Customer } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import { rolesOf, setRoles } from '~server/authz/roles'
import { customers, kycApplications } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { capabilitiesOf, requireCapability } from './capabilities'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

/** A signed-in user, as much of the session as the rules read. */
const sessionOf = (id: string, twoFactorEnabled = true) => ({
  user: { id, email: `${id}@example.org`, name: id, twoFactorEnabled },
})

/** A user with a customer record in the given state. */
async function customer(
  options: {
    status?: CustomerStatus
    verified?: boolean
    secondFactor?: boolean
    role?: boolean
  } = {}
) {
  const row = await createTestCustomer(t, options)
  return {
    customer: row,
    session: sessionOf(row.userId, options.secondFactor ?? true),
  }
}

/**
 * Waits until `done()` holds, or until a session of this test's database
 * waits on a lock: whichever comes first. A statement that waits for
 * another's lock is then known to wait, with no guess at how long.
 */
async function doneOrWaitingOnLock(done: () => boolean) {
  for (let round = 0; round < 500; round += 1) {
    if (done()) return
    const waiting = await t.db.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`
    )
    if (waiting.rows[0].count > 0) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Nothing finished and nothing waits on a lock')
}

const refusal = async (attempt: Promise<Customer>) => {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(ApiProblem)
    return error as ApiProblem
  }
  throw new Error('Expected the action to be refused')
}

describe('a customer whose identity application was declined', () => {
  async function declined(retryAllowed: boolean) {
    const jordan = await customer({ verified: false })
    await t.db.insert(kycApplications).values({
      customerId: jordan.customer.id,
      state: 'rejected',
      retryAllowed,
      residenceCountry: 'PT',
      employmentStatus: 'employed',
      sourceOfFunds: 'salary',
      politicallyExposed: false,
    })
    return jordan
  }

  it('is told so, when it is for good, for every action, and is not told to verify', async () => {
    const jordan = await declined(false)
    for (const action of ACTIONS) {
      const problem = await refusal(
        requireCapability(t.db, jordan.session, action)
      )
      expect(problem.code).toBe('IDENTITY_DECLINED')
      expect(problem.detail).toBe(INELIGIBLE_REASON_COPY.IDENTITY_DECLINED)
    }
    const all = await capabilitiesOf(t.db, jordan.session)
    for (const action of ACTIONS) {
      expect(all[action]).toEqual({
        allowed: false,
        reason: 'IDENTITY_DECLINED',
      })
    }
  })

  it('is still told to verify when a new application may follow', async () => {
    const jordan = await declined(true)
    const problem = await refusal(
      requireCapability(t.db, jordan.session, 'deposit')
    )
    expect(problem.code).toBe('IDENTITY_NOT_VERIFIED')
  })
})

describe('requireCapability', () => {
  it('returns the customer when the action is open', async () => {
    const jordan = await customer()
    for (const action of ACTIONS) {
      expect(await requireCapability(t.db, jordan.session, action)).toEqual(
        jordan.customer
      )
    }
  })

  it.each<[string, Parameters<typeof customer>[0], Action, string]>([
    [
      'a customer who is not verified',
      { verified: false },
      'deposit',
      'IDENTITY_NOT_VERIFIED',
    ],
    [
      'a restricted account',
      { status: 'restricted' },
      'trade',
      'ACCOUNT_RESTRICTED',
    ],
    ['a closed account', { status: 'closed' }, 'convert', 'ACCOUNT_CLOSED'],
    [
      'a withdrawal without a second factor',
      { secondFactor: false },
      'withdraw',
      'SECOND_FACTOR_REQUIRED',
    ],
  ])(
    'answers 403 with the reason as the code for %s',
    async (_, options, action, code) => {
      const who = await customer(options)
      const problem = await refusal(
        requireCapability(t.db, who.session, action)
      )
      expect(problem).toMatchObject({ status: 403, code })
      expect(problem.detail).toBe(
        INELIGIBLE_REASON_COPY[code as keyof typeof INELIGIBLE_REASON_COPY]
      )
    }
  )

  it('answers 403 CUSTOMER_REQUIRED for a user without a customer record', async () => {
    const problem = await refusal(
      requireCapability(t.db, sessionOf('staff_riley'), 'deposit')
    )
    expect(problem).toMatchObject({ status: 403, code: 'CUSTOMER_REQUIRED' })
  })

  it('answers 403 CUSTOMER_REQUIRED for a record without the customer role, until it is given back', async () => {
    const jordan = await customer({ role: false })
    for (const action of ACTIONS) {
      const problem = await refusal(
        requireCapability(t.db, jordan.session, action)
      )
      expect(problem).toMatchObject({ status: 403, code: 'CUSTOMER_REQUIRED' })
    }

    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: jordan.session.user.id,
        roles: ['customer'],
        grantedBy: 'test',
      })
    )
    await expect(
      requireCapability(t.db, jordan.session, 'deposit')
    ).resolves.toMatchObject({ id: jordan.customer.id })
  })

  it('lets a customer without a second factor do everything but withdraw', async () => {
    const sam = await customer({ secondFactor: false })
    for (const action of ['deposit', 'trade', 'convert'] as const) {
      await expect(
        requireCapability(t.db, sam.session, action)
      ).resolves.toMatchObject({ id: sam.customer.id })
    }
  })

  it('sees a change of status at once', async () => {
    const jordan = await customer()
    await requireCapability(t.db, jordan.session, 'withdraw')

    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, jordan.customer.id))

    expect(
      (await refusal(requireCapability(t.db, jordan.session, 'withdraw'))).code
    ).toBe('ACCOUNT_RESTRICTED')
  })

  it('holds the customer as it was until the write commits', async () => {
    const jordan = await customer()
    let restricted = false

    const pending = await withTx(t.db, async (tx) => {
      // The write has checked and is under way
      await requireCapability(tx, jordan.session, 'withdraw')

      // Staff restrict the account at the same moment, elsewhere
      const restrict = t.db
        .update(customers)
        .set({ status: 'restricted' })
        .where(eq(customers.id, jordan.customer.id))
        .then(() => {
          restricted = true
        })
      await new Promise((resolve) => setTimeout(resolve, 300))
      // It waits for the write, so the write finishes on the facts it checked
      expect(restricted).toBe(false)
      // In an object, so the transaction does not wait for the update
      return { restrict }
    })

    await pending.restrict
    expect(restricted).toBe(true)
    // And the next write is refused
    expect(
      (await refusal(requireCapability(t.db, jordan.session, 'withdraw'))).code
    ).toBe('ACCOUNT_RESTRICTED')
  })

  it('makes taking the customer role away wait for a write that passed its check', async () => {
    const jordan = await customer()
    const userId = jordan.session.user.id
    let removed = false
    let removal: Promise<void> | undefined

    await withTx(t.db, async (tx) => {
      // The write has checked and is under way
      await requireCapability(tx, jordan.session, 'withdraw')

      // Staff take the customer role away at the same moment, elsewhere
      removal = withTx(t.db, (other) =>
        setRoles(other, { userId, roles: [], grantedBy: 'test' })
      ).then(() => {
        removed = true
      })
      await doneOrWaitingOnLock(() => removed)

      // It waits for the write, so it has not committed yet
      expect(removed).toBe(false)
      expect(await rolesOf(t.db, userId)).toEqual(['customer'])
    })

    await removal
    expect(await rolesOf(t.db, userId)).toEqual([])
    // And the next write is refused
    expect(
      (await refusal(requireCapability(t.db, jordan.session, 'withdraw'))).code
    ).toBe('CUSTOMER_REQUIRED')
  })

  it('does not make two writes of one customer wait for each other', async () => {
    const jordan = await customer()
    const started = Date.now()

    await withTx(t.db, async (first) => {
      await requireCapability(first, jordan.session, 'deposit')
      // A second write of the same customer checks while the first is open
      await withTx(t.db, async (second) => {
        await requireCapability(second, jordan.session, 'trade')
      })
    })

    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

describe('capabilitiesOf', () => {
  it('refuses everything for a record without the customer role', async () => {
    const jordan = await customer({ role: false })
    const all = await capabilitiesOf(t.db, jordan.session)
    for (const action of ACTIONS) {
      expect(all[action]).toEqual({
        allowed: false,
        reason: 'CUSTOMER_REQUIRED',
      })
    }
  })

  it('reads the facts and gives every action an answer', async () => {
    const sam = await customer({ secondFactor: false })
    expect(await capabilitiesOf(t.db, sam.session)).toEqual({
      deposit: { allowed: true },
      withdraw: { allowed: false, reason: 'SECOND_FACTOR_REQUIRED' },
      trade: { allowed: true },
      convert: { allowed: true },
    })
  })

  it('refuses everything for a user without a customer record', async () => {
    const all = await capabilitiesOf(t.db, sessionOf('staff_morgan'))
    for (const action of ACTIONS) {
      expect(all[action]).toEqual({
        allowed: false,
        reason: 'CUSTOMER_REQUIRED',
      })
    }
  })
})
