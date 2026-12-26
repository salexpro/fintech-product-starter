import { and, eq, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { Role } from '~domain/authz/roles'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { auditLog, customers } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { LedgerUnreachableError } from '~server/ledger/errors'
import { addDestination } from '~server/transfers/destinations'
import {
  createTestAuth,
  createTestUser,
  sessionHeaders,
  signIn,
  type TestAuth,
} from '~test/setup/test-auth'
import {
  createTestCustomer,
  fundTestCustomer,
  fundTestShares,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { OWN_WALLET, parkedTestDeposit } from '~test/setup/test-transfer'
import { callRoute } from '~test/support/route-caller'

import { GET as listBalances } from '~app/api/v1/balances/route'

import { GET as getOpsCustomer } from './[customerId]/route'
import { GET as listOpsCustomers } from './route'
import { POST as searchOpsCustomers } from './search/route'

// The customer routes of the ops console, called the way Next.js calls
// them, on a real database, with real sessions.

/** Whether the ledger answers. */
const ledger = vi.hoisted(() => ({ isDown: false }))
vi.mock('~server/ledger/balances', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~server/ledger/balances')>()
  return {
    ...actual,
    balances: async (...args: Parameters<typeof actual.balances>) => {
      if (ledger.isDown) throw new LedgerUnreachableError()
      return actual.balances(...args)
    },
  }
})

type Schemas = components['schemas']
type OpsCustomer = Schemas['OpsCustomer']
type Listed = {
  customers: Schemas['OpsCustomerSummary'][]
  nextCursor: string | null
}
type Found = {
  customers: Schemas['OpsCustomerSummary'][]
  truncated: boolean
}

interface Person {
  id: string
  name: string
  email: string
  cookie: string
  sessionId: string
}
interface CustomerPerson extends Person {
  customerId: string
  user: { email: string; password: string; totpSecret?: string }
}

let t: TestDb
let testAuth: TestAuth
let clock = new Date('2026-04-01T09:00:00.000Z')
let riley: Person
let morgan: Person
let avery: Person

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
  riley = await staff('Riley Chen', ['ops_reviewer'])
  morgan = await staff('Morgan Diaz', ['ops_admin'])
  avery = await staff('Avery Kim', ['auditor'])
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  // Each test has a minute of its own, and so its own rate limits
  clock = new Date(clock.getTime() + 61_000)
})
afterEach(() => {
  ledger.isDown = false
})

async function signedInAs(name: string, roles: Role[]) {
  const user = await createTestUser(testAuth, t, {
    name,
    totpSecret: `test-${crypto.randomUUID()}`,
  })
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
  )
  const cookie = await signIn(testAuth, user)
  return { user, person: { ...user, cookie, ...(await sessionOf(cookie)) } }
}

const sessionOf = async (cookie: string) => {
  const session = await testAuth.adapter.getSession(sessionHeaders(cookie))
  return { sessionId: session?.id ?? '' }
}

const staff = async (name: string, roles: Role[]): Promise<Person> =>
  (await signedInAs(name, roles)).person

/** A verified customer who is signed in, with a hundred dollars. */
async function customer(
  name = 'Jordan Lee',
  roles: Role[] = ['customer']
): Promise<CustomerPerson> {
  const { user, person } = await signedInAs(name, roles)
  const { id: customerId } = await createTestCustomer(t, { userId: user.id })
  await fundTestCustomer(t, customerId, 100_00n)
  return { ...person, customerId, user }
}

async function answerOf<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(status)
  return body as T
}

const problemOf = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as Schemas['Problem']).code,
})

/** Lists customers. callRoute has no place for a query string. */
function list(who: Person, query: Record<string, string> = {}) {
  const url = `http://localhost:3000/api/ops/v1/customers?${new URLSearchParams(query)}`
  return listOpsCustomers(
    new Request(url, { headers: { cookie: who.cookie } }),
    { params: Promise.resolve({}) }
  )
}

const find = (who: Person, body: { search: string; limit?: number }) =>
  callRoute(searchOpsCustomers, who, { body })

const found = async (who: Person, search: string) =>
  (await answerOf<Found>(await find(who, { search }))).customers.map(
    ({ id }) => id
  )

const pageOf = (who: Person, customerId: string) =>
  callRoute(getOpsCustomer, who, { params: { customerId } })

const page = async (who: Person, customerId: string) =>
  answerOf<OpsCustomer>(await pageOf(who, customerId))

const auditOf = (entityId: string, action: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)))
    .orderBy(auditLog.id)

describe('who may', () => {
  it.each<[string, () => Person, number[]]>([
    ['a reviewer', () => riley, [200, 200]],
    ['an admin', () => morgan, [200, 200]],
    ['an auditor', () => avery, [200, 200]],
  ])('%s finds and opens', async (_, who, expected) => {
    const active = await customer()
    const answers = [await list(who()), await pageOf(who(), active.customerId)]
    expect(answers.map(({ status }) => status)).toEqual(expected)
  })

  it('is nobody without a staff role', async () => {
    const jordan = await customer()
    const other = await customer()
    for (const response of [
      await list(jordan),
      await pageOf(jordan, other.customerId),
    ]) {
      expect(await problemOf(response)).toEqual({
        status: 403,
        code: 'FORBIDDEN',
      })
    }
  })

  it('is never the customer, to whom their own record does not exist', async () => {
    const own = await customer('Robin Hale', ['customer', 'ops_admin'])
    expect(await found(own, own.customerId)).toEqual([])
    expect(await found(own, own.email)).toEqual([])
    expect(await found(own, 'Robin')).toEqual([])
    const { customers: listed } = await answerOf<Listed>(
      await list(own, { limit: '100' })
    )
    expect(listed.map(({ id }) => id)).not.toContain(own.customerId)
    expect(await problemOf(await pageOf(own, own.customerId))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    })
    // To somebody else on staff it is a record like any other
    expect(await found(morgan, own.email)).toEqual([own.customerId])
  })
})

describe('finding a customer', () => {
  it('takes an id, a whole address in any case, and the start of a name', async () => {
    const { customerId, email } = await customer('Philippa Quennell-Marsh')
    for (const search of [
      customerId,
      customerId.toUpperCase(),
      email,
      ` ${email.toUpperCase()} `,
      'phil',
      'PHILIPPA quen',
      'marsh phi',
    ]) {
      expect(await found(riley, search), search).toEqual([customerId])
    }
    for (const search of [
      email.slice(1),
      email.replace('@example.org', '@example.com'),
      'ilippa',
      'phil jones',
      crypto.randomUUID(),
    ]) {
      expect(await found(riley, search), search).toEqual([])
    }
  })

  it('says what to type when it is too little', async () => {
    for (const search of ['ph', '@example.org', 'a@', '...']) {
      const response = await find(riley, { search })
      const problem = await answerOf<Schemas['Problem']>(response, 422)
      expect(problem.errors).toEqual([
        {
          path: 'search',
          message: expect.stringContaining('at least 3 letters'),
        },
      ])
    }
  })

  it('finds no user who is not a customer', async () => {
    expect(await found(morgan, riley.email)).toEqual([])
    expect(await found(morgan, 'Riley Chen')).toEqual([])
  })

  it('sorts a name that many share, and says when there are more', async () => {
    const ids = []
    for (const first of ['Cleo', 'Ada', 'Bea']) {
      ids.push((await customer(`${first} Zanzottera`)).customerId)
    }
    const all = await answerOf<Found>(await find(riley, { search: 'zanz' }))
    expect(all.customers.map(({ name }) => name)).toEqual([
      'Ada Zanzottera',
      'Bea Zanzottera',
      'Cleo Zanzottera',
    ])
    expect(all.truncated).toBe(false)
    const two = await answerOf<Found>(
      await find(riley, { search: 'zanz', limit: 2 })
    )
    expect(two.customers).toHaveLength(2)
    expect(two.truncated).toBe(true)
    expect(all.customers.map(({ id }) => id).sort()).toEqual(ids.sort())
  })

  it('lists everybody, the newest first, a page at a time', async () => {
    const made: string[] = []
    for (let count = 0; count < 5; count += 1) {
      clock = new Date(clock.getTime() + 1)
      made.unshift((await customer()).customerId)
    }
    const seen: string[] = []
    let cursor: string | null = null
    for (let pages = 0; pages < 50; pages += 1) {
      const answer: Listed = await answerOf<Listed>(
        await list(riley, { limit: '2', ...(cursor && { cursor }) })
      )
      seen.push(...answer.customers.map(({ id }) => id))
      cursor = answer.nextCursor
      if (!cursor) break
      clock = new Date(clock.getTime() + 2_000)
    }
    expect(seen.slice(0, 5)).toEqual(made)
    const rows = await t.db.select({ id: customers.id }).from(customers)
    expect(seen).toHaveLength(rows.length)
    expect(new Set(seen).size).toBe(rows.length)
  })
})

describe('the page of a customer', () => {
  it('is everything about them', async () => {
    const jordan = await customer('Jordan Lee')
    const { customerId } = jordan
    await fundTestShares(t, customerId, 2_000_000n)
    const order = await placeTestOrder(t, {
      now: clock,
      customerId,
      price: 'never',
      stuck: false,
    })
    await submitTestConversion(t, {
      now: clock,
      customerId,
      stuck: false,
    })
    await parkedTestDeposit(t, { customerId })
    const hold = await openTestHold(t, { customerId })
    await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        label: 'Ledger wallet',
        address: '0x52908400098527886E0F7030069857D2E4169EE7',
        details: OWN_WALLET,
        actor: { type: 'system' },
        now: clock,
        coolOffHours: 0,
      })
    )

    const body = await page(morgan, customerId)
    expect(body).toMatchObject({
      id: customerId,
      kind: 'person',
      status: 'active',
      name: 'Jordan Lee',
      email: jordan.email,
      user: { id: jordan.id, name: 'Jordan Lee', secondFactor: true },
      application: null,
      capabilities: {
        deposit: { allowed: true },
        withdraw: { allowed: true },
      },
      holds: [{ id: hold.id, state: 'open' }],
      addresses: [
        { label: 'Ledger wallet', address: '0x5290...9ee7', usable: true },
      ],
      timeline: [{ state: 'active', title: 'Opened', tone: 'done' }],
    })
    expect(body.latest.orders).toMatchObject([
      { id: order.id, customerName: 'Jordan Lee' },
    ])
    expect(body.latest.transfers).toHaveLength(1)
    expect(body.latest.conversions).toHaveLength(1)

    // The amounts are the ones the customer's own app shows
    const own = await answerOf<{ balances: Schemas['Balance'][] }>(
      await callRoute(listBalances, jordan)
    )
    expect(body.money?.positions).toHaveLength(own.balances.length)
    for (const { asset, available, locked } of own.balances) {
      expect(body.money?.positions).toContainEqual(
        expect.objectContaining({ asset, available, locked })
      )
    }
    const values = body.money!.positions.map(({ value }) => Number(value))
    expect(Number(body.money?.total)).toBeCloseTo(
      values.reduce((all, value) => all + value, 0),
      2
    )
  })

  it('leaves the audit trail to those who read the audit log', async () => {
    const { customerId } = await customer()
    expect((await page(riley, customerId)).auditTrail).toBeNull()
    expect((await page(avery, customerId)).auditTrail).not.toBeNull()
  })

  it('answers 404 for an id nobody has', async () => {
    expect(await problemOf(await pageOf(riley, crypto.randomUUID()))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    })
  })

  it('writes down who looked, once an hour for each', async () => {
    const { customerId } = await customer()
    await page(riley, customerId)
    await page(riley, customerId)
    await page(avery, customerId)
    const views = () => auditOf(customerId, 'customers.customer.viewed')
    expect((await views()).map(({ actorId }) => actorId)).toEqual([
      riley.id,
      avery.id,
    ])
    // The log cannot be changed, so an old look is one written as old
    const { customerId: other } = await customer()
    await t.db.insert(auditLog).values({
      at: sql`now() - interval '61 minutes'`,
      actorType: 'operator',
      actorId: riley.id,
      action: 'customers.customer.viewed',
      entityType: 'customer',
      entityId: other,
      severity: 'info',
      trigger: 'api',
    })
    await page(riley, other)
    expect(await auditOf(other, 'customers.customer.viewed')).toHaveLength(2)
  })

  it('goes on without the ledger', async () => {
    const { customerId } = await customer()
    ledger.isDown = true
    const body = await page(riley, customerId)
    expect(body.money).toBeNull()
  })
})
