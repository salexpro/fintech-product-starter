import { count, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ROLES } from '~domain/authz/roles'
import { customerAccountCode } from '~domain/ledger/accounts'
import { provisionUser } from '~server/auth/better-auth/provision'
import { rolesOf } from '~server/authz/roles'
import {
  callAuth,
  createTestAuth,
  currentTotp,
  sessionHeaders,
  signIn,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  authAccount,
  authTwoFactor,
  authUser,
  customers,
  ledgerAccounts,
  userRoles,
} from './schema'
import {
  PERSONA_PASSWORD,
  PERSONAS,
  personaTotpSecret,
  seedPersonas,
} from './seed'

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
  it('are the five from the plan, one for each kind of user', () => {
    expect(PERSONAS.map((persona) => [persona.name, persona.roles])).toEqual([
      ['Jordan Lee', ['customer']],
      ['Sam Patel', ['customer']],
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
    expect(expected).toHaveLength(2)
    expect(rows.map((row) => row.userId).sort()).toEqual(expected.sort())

    for (const customer of rows) {
      // Not verified yet: the identity checks come later
      expect(customer).toMatchObject({ status: 'active', verifiedAt: null })
      const accounts = await t.db
        .select()
        .from(ledgerAccounts)
        .where(eq(ledgerAccounts.code, customerAccountCode(customer.id)))
      expect(accounts).toHaveLength(1)
    }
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
    const [jordan, , riley] = PERSONAS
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
        .select({ id: authAccount.id, password: authAccount.password })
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
    // The same customers, with the ids and the accounts they had
    expect(byId(after.customers)).toEqual(byId(before.customers))
    expect(byId(after.customerAccounts)).toEqual(byId(before.customerAccounts))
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
