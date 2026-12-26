import { and, count, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ROLES } from '~domain/authz/roles'
import { PERSONAS, personaByKey } from '~domain/demo/personas'
import { customerAccountCode } from '~domain/ledger/accounts'
import { provisionUser } from '~server/auth/better-auth/provision'
import { rolesOf } from '~server/authz/roles'
import { verifyCustomer } from '~server/customers/changes'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'
import { capabilitiesOf } from '~server/eligibility/capabilities'
import { watchedCounterparty } from '~server/providers/screening/mock'
import {
  callAuth,
  createTestAuth,
  currentTotp,
  sessionHeaders,
  signIn,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { withTx } from './client'
import {
  auditLog,
  authAccount,
  authTwoFactor,
  authUser,
  customers,
  ledgerAccounts,
  userRoles,
  withdrawalDestinations,
} from './schema'
import { PERSONA_ADDRESSES, seedPersonaAddresses, seedPersonas } from './seed'

let t: TestDb
let testAuth: TestAuth

const seed = () =>
  seedPersonas(t.db, (db, input) => provisionUser(testAuth.auth, db, input))

const personaIds = PERSONAS.map((persona) => persona.id)

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  await seed()
})

afterAll(() => t.close())

describe('the personas', () => {
  it('are seven, at least one for each role', () => {
    expect(PERSONAS.map((persona) => [persona.name, persona.roles])).toEqual([
      ['Jordan Lee', ['customer']],
      ['Sam Patel', ['customer']],
      ['Dana Ortiz', ['customer']],
      ['Casey Wells', ['customer']],
      ['Riley Chen', ['ops_reviewer']],
      ['Morgan Diaz', ['ops_admin']],
      ['Avery Kim', ['auditor']],
    ])
    expect(new Set(PERSONAS.flatMap((persona) => persona.roles))).toEqual(
      new Set(ROLES)
    )
  })

  it('use addresses that cannot belong to anyone', () => {
    for (const persona of PERSONAS) {
      expect(persona.email).toMatch(/@example\.org$/)
    }
  })

  it('have credentials that are plainly not real', () => {
    expect(PERSONA_PASSWORD).toMatch(/^demo-/)
    for (const persona of PERSONAS) {
      expect(personaTotpSecret(persona)).toMatch(/^demo-authenticator-/)
    }
  })
})

describe('seedPersonas', () => {
  it('creates every persona with their roles', async () => {
    const users = await t.db
      .select()
      .from(authUser)
      .where(inArray(authUser.id, personaIds))
    expect(users).toHaveLength(PERSONAS.length)

    for (const persona of PERSONAS) {
      const user = users.find((candidate) => candidate.id === persona.id)
      expect(user).toMatchObject({
        name: persona.name,
        email: persona.email,
        twoFactorEnabled: persona.authenticator,
      })
      expect(await rolesOf(t.db, persona.id)).toEqual(persona.roles)
    }
  })

  it('opens a customer record and a ledger account for the customers, and for nobody else', async () => {
    const rows = await t.db
      .select()
      .from(customers)
      .where(inArray(customers.userId, personaIds))
    const expected = PERSONAS.filter((persona) =>
      persona.roles.includes('customer')
    ).map((persona) => persona.id)
    expect(expected).toHaveLength(4)
    expect(rows.map((row) => row.userId).sort()).toEqual(expected.sort())

    for (const customer of rows) {
      expect(customer.status).toBe('active')
      const accounts = await t.db
        .select()
        .from(ledgerAccounts)
        .where(eq(ledgerAccounts.code, customerAccountCode(customer.id)))
      expect(accounts).toHaveLength(1)
    }
  })

  it('verifies the personas who start verified, and nobody else', async () => {
    expect(
      PERSONAS.filter((persona) => persona.verified).map(
        (persona) => persona.key
      )
    ).toEqual(['jordan', 'dana', 'casey'])
    // Only a customer has a record to verify
    for (const persona of PERSONAS) {
      if (persona.verified) expect(persona.roles).toContain('customer')
    }

    const rows = await t.db
      .select()
      .from(customers)
      .where(inArray(customers.userId, personaIds))
    for (const customer of rows) {
      const persona = PERSONAS.find((p) => p.id === customer.userId)!
      expect(customer.verifiedAt !== null, persona.name).toBe(persona.verified)
    }
  })

  it('lets the verified persona move money, and sends the new one to onboarding first', async () => {
    const capabilitiesFor = async (key: string) => {
      const persona = PERSONAS.find((candidate) => candidate.key === key)!
      const user = await testAuth.adapter.users.find(t.db, persona.id)
      return capabilitiesOf(t.db, { user: user! })
    }

    // Jordan: verified, with an authenticator
    expect(await capabilitiesFor('jordan')).toEqual({
      deposit: { allowed: true },
      withdraw: { allowed: true },
      trade: { allowed: true },
      convert: { allowed: true },
    })
    // Sam: the persona who walks through onboarding
    const sam = await capabilitiesFor('sam')
    for (const capability of Object.values(sam)) {
      expect(capability).toEqual({
        allowed: false,
        reason: 'IDENTITY_NOT_VERIFIED',
      })
    }
    // Staff have no customer record at all
    const riley = await capabilitiesFor('riley')
    expect(riley.deposit).toEqual({
      allowed: false,
      reason: 'CUSTOMER_REQUIRED',
    })
  })

  it('writes one audit row for the verification, by the system', async () => {
    const jordan = PERSONAS.find((persona) => persona.key === 'jordan')!
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.userId, jordan.id))
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'customers.customer.verified'),
          eq(auditLog.entityId, customer.id)
        )
      )
    expect(rows).toEqual([
      expect.objectContaining({ actorType: 'system', trigger: 'system' }),
    ])
  })

  it('lets each one sign in, with the second factor where they have one', async () => {
    for (const persona of PERSONAS) {
      const cookie = await signIn(testAuth, {
        email: persona.email,
        password: PERSONA_PASSWORD,
        totpSecret: persona.authenticator
          ? personaTotpSecret(persona)
          : undefined,
      })
      const session = await testAuth.adapter.getSession(sessionHeaders(cookie))
      expect(session?.user.id).toBe(persona.id)
    }
  })

  it('refuses a persona with an authenticator who brings only the password', async () => {
    const jordan = PERSONAS[0]
    const response = await callAuth(testAuth, '/sign-in/email', {
      body: { email: jordan.email, password: PERSONA_PASSWORD },
    })
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true })
    const wrong = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split('; ')[0])
        .join('; '),
      body: { code: '000000' },
    })
    expect(wrong.status).toBe(401)
  })

  it('gives each persona their own authenticator secret', async () => {
    const jordan = personaByKey('jordan')!
    const riley = personaByKey('riley')!
    const now = new Date()
    expect(await currentTotp(personaTotpSecret(jordan), now)).not.toBe(
      await currentTotp(personaTotpSecret(riley), now)
    )
  })

  it('changes nothing when it runs again', async () => {
    const snapshot = async () => ({
      users: await t.db
        .select()
        .from(authUser)
        .where(inArray(authUser.id, personaIds)),
      accounts: await t.db
        // When it was written too: a password hashed again is the same here
        // (rememberPasswords)
        .select({
          id: authAccount.id,
          password: authAccount.password,
          updatedAt: authAccount.updatedAt,
        })
        .from(authAccount)
        .where(inArray(authAccount.userId, personaIds)),
      factors: await t.db
        .select({ id: authTwoFactor.id, secret: authTwoFactor.secret })
        .from(authTwoFactor)
        .where(inArray(authTwoFactor.userId, personaIds)),
      roles: await t.db
        .select()
        .from(userRoles)
        .where(inArray(userRoles.userId, personaIds)),
      customers: await t.db
        .select()
        .from(customers)
        .where(inArray(customers.userId, personaIds)),
      customerAccounts: await t.db
        .select()
        .from(ledgerAccounts)
        .where(eq(ledgerAccounts.kind, 'customer')),
      verifications: (
        await t.db
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(eq(auditLog.action, 'customers.customer.verified'))
      ).length,
    })
    const byId = <Row extends { id: string }>(rows: Row[]) =>
      [...rows].sort((a, b) => a.id.localeCompare(b.id))

    const before = await snapshot()
    await seed()
    await seed()
    const after = await snapshot()

    // Same rows, same password hashes, same encrypted secrets
    expect(byId(after.accounts)).toEqual(byId(before.accounts))
    expect(byId(after.factors)).toEqual(byId(before.factors))
    expect(after.roles).toHaveLength(before.roles.length)
    // The same customers, with the ids and the accounts they had, and
    // the same time of verification: it is set once and kept
    expect(byId(after.customers)).toEqual(byId(before.customers))
    expect(byId(after.customerAccounts)).toEqual(byId(before.customerAccounts))
    expect(after.verifications).toBe(before.verifications)
    expect(after.verifications).toBe(
      PERSONAS.filter((persona) => persona.verified).length
    )
    const [{ users }] = await t.db
      .select({ users: count() })
      .from(authUser)
      .where(inArray(authUser.id, personaIds))
    expect(users).toBe(PERSONAS.length)
  })

  it('puts a persona back in line after someone changed it', async () => {
    const morgan = PERSONAS.find((persona) => persona.key === 'morgan')!
    await t.db.delete(userRoles).where(eq(userRoles.userId, morgan.id))
    await t.db
      .update(authUser)
      .set({ name: 'Somebody Else' })
      .where(eq(authUser.id, morgan.id))

    await seed()

    expect(await rolesOf(t.db, morgan.id)).toEqual(['ops_admin'])
    const [user] = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, morgan.id))
    expect(user.name).toBe('Morgan Diaz')
  })

  it('keeps a verification that a persona who starts without one got by hand', async () => {
    const sam = PERSONAS.find((persona) => persona.key === 'sam')!
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.userId, sam.id))
    const at = new Date('2026-03-01T10:00:00.000Z')
    await withTx(t.db, (tx) =>
      verifyCustomer(tx, {
        customerId: customer.id,
        actor: { type: 'system' },
        at,
      })
    )

    await seed()

    const [after] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.id, customer.id))
    expect(after.verifiedAt).toEqual(at)
  })

  it('refuses a persona marked verified who is not a customer', async () => {
    const staff = {
      ...PERSONAS.find((persona) => persona.key === 'avery')!,
      id: 'persona_test_verified_staff',
      email: 'verified.staff@example.org',
      verified: true,
    }
    await expect(
      seedPersonas(
        t.db,
        (db, input) => provisionUser(testAuth.auth, db, input),
        [staff]
      )
    ).rejects.toThrow(/marked verified and has no customer record/)
    // Nothing of that persona was kept
    const users = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, staff.id))
    expect(users).toHaveLength(0)
  })

  it('keeps an authenticator that a persona without one set up by hand', async () => {
    const sam = PERSONAS.find((persona) => persona.key === 'sam')!
    await provisionUser(testAuth.auth, t.db, {
      id: sam.id,
      email: sam.email,
      name: sam.name,
      password: PERSONA_PASSWORD,
      totpSecret: 'set-up-by-hand',
    })

    await seed()

    const [user] = await t.db
      .select()
      .from(authUser)
      .where(eq(authUser.id, sam.id))
    expect(user.twoFactorEnabled).toBe(true)
  })
})

describe('seedPersonaAddresses', () => {
  const now = new Date('2026-03-02T09:00:00.000Z')

  const addressesOf = async (key: string) => {
    const persona = PERSONAS.find((each) => each.key === key)!
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.userId, persona.id))
    return t.db
      .select()
      .from(withdrawalDestinations)
      .where(eq(withdrawalDestinations.customerId, customer.id))
      .orderBy(withdrawalDestinations.label)
  }

  it('gives the verified customer two addresses to send to at once, and nobody else any', async () => {
    await seedPersonaAddresses(t.db, PERSONAS, now)

    const jordan = await addressesOf('jordan')
    expect(jordan.map((row) => [row.label, row.address])).toEqual(
      PERSONA_ADDRESSES.map(({ label, address }) => [label, address])
    )
    for (const row of jordan) {
      expect(row.usableAfter.getTime()).toBeLessThanOrEqual(now.getTime())
      expect(row.removedAt).toBeNull()
    }
    expect(await addressesOf('sam')).toEqual([])
  })

  it('has one address the mock screening clears and one it holds', () => {
    const [plain, watched] = PERSONA_ADDRESSES
    const asCounterparty = (reference: string) => ({
      kind: 'chain_address' as const,
      reference,
    })
    expect(watchedCounterparty(asCounterparty(plain.address))).toBeNull()
    expect(watchedCounterparty(asCounterparty(watched.address))).not.toBeNull()
  })

  it('changes nothing when it runs again, and leaves an address removed by hand removed', async () => {
    const [first] = await addressesOf('jordan')
    await t.db
      .update(withdrawalDestinations)
      .set({ removedAt: now })
      .where(eq(withdrawalDestinations.id, first.id))
    const before = await addressesOf('jordan')

    await seedPersonaAddresses(t.db, PERSONAS, now)

    expect(await addressesOf('jordan')).toEqual(before)
  })
})
