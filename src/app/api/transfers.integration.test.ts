import { and, eq, lt } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { overrideScreening } from '~server/compliance/screening'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import {
  customers,
  ledgerBalances,
  stepUpGrants,
  transfers,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances, health } from '~server/ledger'
import { runBackgroundWork } from '~server/work/run'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { POST as createDeposit } from './v1/deposits/route'
import { GET as listFundingSources } from './v1/funding-sources/route'
import { POST as verifyStepUp } from './v1/step-up/verify/route'
import { GET as getTransfer } from './v1/transfers/[transferId]/route'
import { GET as listTransfers } from './v1/transfers/route'
import { POST as createWithdrawal } from './v1/withdrawals/route'

// The transfer routes, called the way Next.js calls them, with real
// sessions, real step-up and the real outbox behind them.

type Handler = (request: Request, context: RouteContext) => Promise<Response>

let t: TestDb
let testAuth: TestAuth
let clock = new Date()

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
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => overrideScreening(undefined))

afterEach(async () => {
  expect((await health(t.db)).ok).toBe(true)
  const negative = await t.db
    .select()
    .from(ledgerBalances)
    .where(
      and(
        eq(ledgerBalances.accountKind, 'customer'),
        lt(ledgerBalances.amount, 0n)
      )
    )
  expect(negative).toEqual([])
})

interface Person {
  userId: string
  customerId: string | null
  totpSecret: string
  cookie: string
}

/**
 * A signed-in person with an authenticator. A customer by default,
 * with a verified identity unless told otherwise.
 */
async function person(
  options: { customer?: boolean; verified?: boolean } = {}
): Promise<Person> {
  const { customer = true, verified = true } = options
  const totpSecret = `transfers-test-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, { totpSecret })
  let customerId: string | null = null
  if (customer) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles: ['customer'], grantedBy: 'test' })
    )
    const record = await customerOfUser(t.db, user.id)
    customerId = record!.id
    if (verified) {
      await t.db
        .update(customers)
        .set({ verifiedAt: clock })
        .where(eq(customers.id, customerId))
    }
  }
  return {
    userId: user.id,
    customerId,
    totpSecret,
    cookie: await signIn(testAuth, user),
  }
}

interface CallOptions {
  cookie: string
  body?: unknown
  key?: string
  query?: Record<string, string>
  params?: Record<string, string>
}

function call(
  handler: Handler,
  method: 'GET' | 'POST',
  path: string,
  options: CallOptions
) {
  const headers = new Headers({ origin: TEST_ORIGIN, cookie: options.cookie })
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (method === 'POST') {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  const url = new URL(`${TEST_ORIGIN}${path}`)
  for (const [name, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(name, value)
  }
  return handler(
    new Request(url, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const deposit = (who: Person, body: unknown, key?: string) =>
  call(createDeposit, 'POST', '/api/v1/deposits', {
    cookie: who.cookie,
    body,
    key,
  })

const withdraw = (who: Person, body: unknown, key?: string) =>
  call(createWithdrawal, 'POST', '/api/v1/withdrawals', {
    cookie: who.cookie,
    body,
    key,
  })

const read = (who: Person, transferId: string) =>
  call(getTransfer, 'GET', `/api/v1/transfers/${transferId}`, {
    cookie: who.cookie,
    params: { transferId },
  })

const list = (who: Person, query: Record<string, string> = {}) =>
  call(listTransfers, 'GET', '/api/v1/transfers', {
    cookie: who.cookie,
    query,
  })

/** Verifies for a scope with the next authenticator code. */
async function verify(who: Person, scope: string) {
  clock = new Date(clock.getTime() + 30_000)
  const response = await call(verifyStepUp, 'POST', '/api/v1/step-up/verify', {
    cookie: who.cookie,
    body: {
      scope,
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
  expect(response.status).toBe(200)
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

interface WireTransfer {
  id: string
  kind: string
  state: string
  amount: string
  final: boolean
  failureCode: string | null
}

const transferOf = async (response: Response) =>
  ((await response.json()) as { transfer: WireTransfer }).transfer

const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
  })

async function usdOf(customerId: string) {
  const usd = (await customerBalances(t.db, customerId)).find(
    (balance) => balance.asset.code === 'USD'
  )
  return {
    available: usd?.available ?? 0n,
    locked: usd?.locked ?? 0n,
  }
}

const transfersOf = (customerId: string) =>
  t.db.select().from(transfers).where(eq(transfers.customerId, customerId))

const checking = 'fs_demo_checking'

describe('POST /api/v1/deposits', () => {
  it('answers 201 with a transfer that is processing, and nothing else', async () => {
    const jordan = await person()
    const response = await deposit(jordan, {
      amount: '25.00',
      fundingSourceId: checking,
    })

    expect(response.status).toBe(201)
    const transfer = await transferOf(response)
    expect(transfer).toEqual({
      id: expect.any(String),
      kind: 'deposit',
      rail: 'bank',
      asset: { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 },
      amount: '25.00',
      state: 'processing',
      final: false,
      failureCode: null,
      fundingSource: {
        id: checking,
        label: expect.any(String),
        bankName: expect.any(String),
        accountEnding: expect.stringMatching(/^\d{4}$/),
      },
      createdAt: clock.toISOString(),
      completedAt: null,
    })
    // Nothing of the product's own state or the provider leaves the server
    expect(Object.keys(transfer)).not.toContain('providerReference')
  })

  it('reads the amount as a decimal string of the asset, and refuses anything else', async () => {
    const jordan = await person()
    for (const amount of ['25.001', '-5.00', '1e3', '', 25]) {
      const response = await deposit(jordan, {
        amount,
        fundingSourceId: checking,
      })
      expect(response.status, String(amount)).toBe(422)
    }
    const tooSmall = await deposit(jordan, {
      amount: '0.99',
      fundingSourceId: checking,
    })
    expect(await problemOf(tooSmall)).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [
        { path: 'amount', message: 'The smallest deposit is 1.00 USD.' },
      ],
    })
    const unknown = await deposit(jordan, {
      amount: '10.00',
      fundingSourceId: 'fs_typed_by_hand',
    })
    expect((await problemOf(unknown)).errors).toEqual([
      {
        path: 'fundingSourceId',
        message: 'Choose one of your linked accounts.',
      },
    ])
    expect(await transfersOf(jordan.customerId!)).toEqual([])
  })

  it('needs a customer whose identity is verified', async () => {
    const sam = await person({ verified: false })
    const refused = await deposit(sam, {
      amount: '25.00',
      fundingSourceId: checking,
    })
    expect(refused.status).toBe(403)
    expect((await problemOf(refused)).code).toBe('IDENTITY_NOT_VERIFIED')

    const staff = await person({ customer: false })
    const notACustomer = await deposit(staff, {
      amount: '25.00',
      fundingSourceId: checking,
    })
    expect((await problemOf(notACustomer)).code).toBe('CUSTOMER_REQUIRED')
  })

  it('makes one transfer of 20 requests with one key, and answers them all the same', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    const body = { amount: '42.00', fundingSourceId: checking }

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => deposit(jordan, body, key))
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array<number>(20).fill(201)
    )
    expect(
      responses.filter(
        (response) => response.headers.get('idempotent-replayed') === 'true'
      )
    ).toHaveLength(19)
    const ids = new Set(
      await Promise.all(
        responses.map(async (response) => (await transferOf(response)).id)
      )
    )
    expect(ids.size).toBe(1)
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
  })

  it('refuses the same key with another body', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    expect(
      (
        await deposit(
          jordan,
          { amount: '10.00', fundingSourceId: checking },
          key
        )
      ).status
    ).toBe(201)

    const other = await deposit(
      jordan,
      { amount: '11.00', fundingSourceId: checking },
      key
    )
    expect(other.status).toBe(409)
    expect((await problemOf(other)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
  })

  it('answers a replay with the stored 201 while the transfer is under way, and 409 once it failed', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    // The mock bank refuses an amount ending in 15
    const body = { amount: '30.15', fundingSourceId: checking }

    const first = await deposit(jordan, body, key)
    expect(first.status).toBe(201)
    const replay = await deposit(jordan, body, key)
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')

    await work()
    const { id } = await transferOf(first)
    const failed = await transferOf(await read(jordan, id))
    expect(failed).toMatchObject({
      state: 'failed',
      final: true,
      failureCode: 'DECLINED',
    })

    const late = await deposit(jordan, body, key)
    expect(late.status).toBe(409)
    expect((await problemOf(late)).code).toBe('IDEMPOTENCY_RESOURCE_CLOSED')
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
  })
})

describe('POST /api/v1/withdrawals', () => {
  it('asks for step-up, then locks the amount with the same key', async () => {
    const jordan = await person()
    await fundTestCustomer(t, jordan.customerId!, 200_00n)
    const key = crypto.randomUUID()
    const body = { amount: '75.25', fundingSourceId: checking }

    const challenged = await withdraw(jordan, body, key)
    expect(challenged.status).toBe(403)
    expect(await problemOf(challenged)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'withdrawal:create',
    })
    expect(await transfersOf(jordan.customerId!)).toEqual([])

    await verify(jordan, 'withdrawal:create')
    const created = await withdraw(jordan, body, key)
    expect(created.status).toBe(201)
    expect(await transferOf(created)).toMatchObject({
      kind: 'withdrawal',
      amount: '75.25',
      state: 'processing',
      final: false,
    })
    expect(await usdOf(jordan.customerId!)).toEqual({
      available: 124_75n,
      locked: 75_25n,
    })

    // One grant, one withdrawal: the next one asks again
    const next = await withdraw(jordan, {
      amount: '1.00',
      fundingSourceId: checking,
    })
    expect(next.status).toBe(403)
    expect((await problemOf(next)).code).toBe('STEP_UP_REQUIRED')
  })

  it('answers INSUFFICIENT_FUNDS with nothing locked, and keeps the grant for the next try', async () => {
    const jordan = await person()
    await fundTestCustomer(t, jordan.customerId!, 50_00n)
    await verify(jordan, 'withdrawal:create')
    const key = crypto.randomUUID()
    const body = { amount: '60.00', fundingSourceId: checking }

    const refused = await withdraw(jordan, body, key)
    expect(refused.status).toBe(409)
    expect(await problemOf(refused)).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      detail: 'You do not have 60.00 USD available.',
    })
    expect(await usdOf(jordan.customerId!)).toEqual({
      available: 50_00n,
      locked: 0n,
    })
    const grants = await t.db
      .select()
      .from(stepUpGrants)
      .where(eq(stepUpGrants.userId, jordan.userId))
    expect(grants.map((grant) => grant.consumedAt)).toEqual([null])

    // Nothing was stored under the key: once the money is there, the
    // same request goes through on the same grant
    await fundTestCustomer(t, jordan.customerId!, 10_00n)
    expect((await withdraw(jordan, body, key)).status).toBe(201)
  })

  it('needs the capability to withdraw, also with a grant', async () => {
    const sam = await person({ verified: false })
    await verify(sam, 'withdrawal:create')
    const refused = await withdraw(sam, {
      amount: '10.00',
      fundingSourceId: checking,
    })
    expect(refused.status).toBe(403)
    expect((await problemOf(refused)).code).toBe('IDENTITY_NOT_VERIFIED')

    const restricted = await person()
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, restricted.customerId!))
    await verify(restricted, 'withdrawal:create')
    const blocked = await withdraw(restricted, {
      amount: '10.00',
      fundingSourceId: checking,
    })
    expect((await problemOf(blocked)).code).toBe('ACCOUNT_RESTRICTED')
  })

  it('shows a held withdrawal as in review, with no reason anywhere', async () => {
    const jordan = await person()
    await fundTestCustomer(t, jordan.customerId!, 100_00n)
    overrideScreening(async () => ({
      outcome: 'hold',
      holdId: 'hold_route_test',
      reason: 'SCREENING_AMOUNT_LIMIT',
    }))
    await verify(jordan, 'withdrawal:create')
    const created = await transferOf(
      await withdraw(jordan, { amount: '40.00', fundingSourceId: checking })
    )
    await work()

    const response = await read(jordan, created.id)
    const text = await response.clone().text()
    expect(await response.json()).toMatchObject({
      transfer: { state: 'in_review', final: false, failureCode: null },
      timeline: [
        { title: 'Withdrawal requested', tone: 'done' },
        { title: 'In review', tone: 'attention' },
      ],
    })
    for (const secret of ['SCREENING', 'hold_route_test']) {
      expect(text).not.toContain(secret)
    }
  })
})

describe('GET /api/v1/transfers', () => {
  it('lists the customer own transfers, newest first, a page at a time', async () => {
    const jordan = await person()
    const other = await person()
    const made: string[] = []
    for (const amount of ['10.00', '11.00', '12.00', '13.00', '14.00']) {
      clock = new Date(clock.getTime() + 1000)
      const response = await deposit(jordan, {
        amount,
        fundingSourceId: checking,
      })
      made.push((await transferOf(response)).id)
    }
    await deposit(other, { amount: '99.00', fundingSourceId: checking })

    const seen: string[] = []
    let cursor: string | null = null
    do {
      const response = await list(
        jordan,
        cursor ? { limit: '2', cursor } : { limit: '2' }
      )
      expect(response.status).toBe(200)
      const page = (await response.json()) as {
        transfers: WireTransfer[]
        nextCursor: string | null
      }
      expect(page.transfers.length).toBeLessThanOrEqual(2)
      seen.push(...page.transfers.map((transfer) => transfer.id))
      cursor = page.nextCursor
    } while (cursor)

    expect(seen).toEqual([...made].reverse())
  })

  it('refuses a cursor it did not hand out', async () => {
    const jordan = await person()
    const response = await list(jordan, { cursor: 'not-a-cursor' })
    expect(response.status).toBe(422)
    expect((await problemOf(response)).errors).toEqual([
      { path: 'cursor', message: 'This is not a cursor of this list.' },
    ])
  })
})

describe('GET /api/v1/transfers/{transferId}', () => {
  it('answers 404 for a transfer of someone else, as for none at all', async () => {
    const jordan = await person()
    const other = await person()
    const theirs = await transferOf(
      await deposit(other, { amount: '10.00', fundingSourceId: checking })
    )

    for (const id of [theirs.id, crypto.randomUUID()]) {
      const response = await read(jordan, id)
      expect(response.status).toBe(404)
      expect((await problemOf(response)).code).toBe('NOT_FOUND')
    }
    expect((await read(other, theirs.id)).status).toBe(200)
  })

  it('refuses an id that is not a UUID before it reaches the database', async () => {
    const jordan = await person()
    const response = await read(jordan, 'not-a-uuid')
    expect(response.status).toBe(422)
  })
})

describe('GET /api/v1/funding-sources', () => {
  it('lists the two made-up linked accounts, and nothing to type a number into', async () => {
    const jordan = await person()
    const response = await call(
      listFundingSources,
      'GET',
      '/api/v1/funding-sources',
      { cookie: jordan.cookie }
    )
    expect(response.status).toBe(200)
    const { fundingSources } = (await response.json()) as {
      fundingSources: { id: string; accountEnding: string }[]
    }
    expect(fundingSources.map((source) => source.id)).toEqual([
      'fs_demo_checking',
      'fs_demo_savings',
    ])
  })
})
