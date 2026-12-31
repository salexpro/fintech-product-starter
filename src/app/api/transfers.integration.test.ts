import { and, eq } from 'drizzle-orm'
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

import { reverseJournal } from '~domain/ledger/journal'
import {
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
  withdrawalLocked,
} from '~domain/ledger/templates'
import { requestDigest as digestOf } from '~domain/step-up/digest'
import { checksumAddress } from '~domain/transfers/destinations'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { overrideScreening } from '~server/compliance/screening'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { requestRecordId } from '~server/db/record-id'
import {
  customers,
  auditLog,
  idempotencyRecords,
  stepUpGrants,
  transfers,
  withdrawalDestinations,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  customerBalances,
  health,
  LedgerOutcomeUnknownError,
} from '~server/ledger'
import { addDestination as addAddress } from '~server/transfers/destinations'
import { travelRuleProvider } from '~server/providers/travelRule'
import {
  createMockTravelRule,
  MOCK_COUNTERPARTIES,
} from '~server/providers/travelRule/mock'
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
import { OWN_WALLET } from '~test/setup/test-transfer'
import {
  customersBelowZero,
  postJournals as post,
  storeOfRun,
} from '~test/setup/test-ledger'

import { POST as createDeposit } from './v1/deposits/route'
import { DELETE as removeDestination } from './v1/destinations/[destinationId]/route'
import {
  GET as listDestinations,
  POST as addDestination,
} from './v1/destinations/route'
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
  expect(await customersBelowZero(t)).toEqual([])
})

interface Person {
  userId: string
  email: string
  password: string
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
    email: user.email,
    password: user.password,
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
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  options: CallOptions
) {
  const headers = new Headers({ origin: TEST_ORIGIN, cookie: options.cookie })
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  if (method !== 'GET') {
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

/** Verifies for one request, by its body, with the next authenticator code. */
async function verify(
  who: Person,
  scope: 'withdrawal:create' | 'destination:add',
  body: unknown
) {
  clock = new Date(clock.getTime() + 30_000)
  const response = await call(verifyStepUp, 'POST', '/api/v1/step-up/verify', {
    cookie: who.cookie,
    body: {
      scope,
      request: { body },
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

/** ACUSD for a customer, minted from dollars as the product does. */
async function fundAcusdFor(who: Person, cents: bigint) {
  const reference = crypto.randomUUID()
  const customerId = who.customerId!
  const deposit = { transferId: reference, customerId, amount: cents }
  const mint = { conversionId: reference, customerId, usdAmount: cents }
  await withTx(t.db, async (tx) => {
    for (const journal of [
      depositInitiated(deposit),
      depositSettled(deposit),
      mintLocked(mint),
      ...mintAccepted(mint),
      mintConfirmed(mint),
    ]) {
      await post(tx, journal)
    }
  })
}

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
      destination: null,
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
      errors: [{ path: 'amount', message: 'The smallest deposit is $1.00.' }],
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

  it('answers a key whose record was purged as spent, from the id of the transfer', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    const body = { amount: '12.00', fundingSourceId: checking }
    expect((await deposit(jordan, body, key)).status).toBe(201)
    // As the daily job does after 24 hours
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    const again = await deposit(jordan, body, key)

    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
  })

  it('takes a key in capital letters as the same key, also after its record was purged', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    const body = { amount: '12.00', fundingSourceId: checking }
    expect((await deposit(jordan, body, key)).status).toBe(201)
    const replay = await deposit(jordan, body, key.toUpperCase())
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    // As the daily job does after 24 hours
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    const again = await deposit(jordan, body, key.toUpperCase())

    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
  })

  it('answers a key that a record with another id holds as spent, from the index on the key', async () => {
    const jordan = await person()
    const body = { amount: '12.00', fundingSourceId: checking }
    expect((await deposit(jordan, body)).status).toBe(201)
    const [made] = await transfersOf(jordan.customerId!)
    // A record from before ids were made from the key
    const key = crypto.randomUUID()
    await t.db
      .update(transfers)
      .set({ idempotencyKey: key })
      .where(eq(transfers.id, made.id))

    const again = await deposit(jordan, body, key)

    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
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

  it('never answers a failed transfer as created once its idempotency record is purged', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    // The mock bank refuses an amount ending in 15
    const body = { amount: '30.15', fundingSourceId: checking }
    expect((await deposit(jordan, body, key)).status).toBe(201)
    await work()
    expect((await transfersOf(jordan.customerId!))[0].state).toBe('failed')
    // As the daily job does after 24 hours
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    const replay = await deposit(jordan, body, key)

    // Not the old 201 with a failed transfer in it: the key is spent
    expect(replay.status).toBe(409)
    expect((await problemOf(replay)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
  })
})

describe('POST /api/v1/withdrawals', () => {
  it('answers 503 when the ledger does not say whether the lock is in, and takes the same key again', async () => {
    const jordan = await person()
    await fundTestCustomer(t, jordan.customerId!, 200_00n)
    const key = crypto.randomUUID()
    const body = { amount: '75.25', fundingSourceId: checking }
    await verify(jordan, 'withdrawal:create', body)

    vi.spyOn(await storeOfRun(), 'post').mockRejectedValueOnce(
      new LedgerOutcomeUnknownError()
    )
    const unknown = await withdraw(jordan, body, key)
    expect(unknown.status).toBe(503)
    expect(unknown.headers.get('retry-after')).toBe('5')
    expect((await problemOf(unknown)).code).toBe('SERVICE_UNAVAILABLE')
    expect(await transfersOf(jordan.customerId!)).toEqual([])

    expect((await withdraw(jordan, body, key)).status).toBe(201)
    expect(await usdOf(jordan.customerId!)).toEqual({
      available: 124_75n,
      locked: 75_25n,
    })
  })

  it('answers a key whose lock was given back with no record as spent', async () => {
    const jordan = await person()
    const customerId = jordan.customerId!
    await fundTestCustomer(t, customerId, 200_00n)
    const key = crypto.randomUUID()
    // The lock of a request that was lost, released by the platform
    const lock = withdrawalLocked({
      transferId: requestRecordId('transfers', customerId, key),
      customerId,
      asset: 'USD',
      amount: 75_25n,
    })
    await withTx(t.db, (tx) => post(tx, lock, reverseJournal(lock)))
    const body = { amount: '75.25', fundingSourceId: checking }
    await verify(jordan, 'withdrawal:create', body)

    const again = await withdraw(jordan, body, key)

    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await transfersOf(customerId)).toEqual([])
    expect(await usdOf(customerId)).toEqual({ available: 200_00n, locked: 0n })
  })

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

    await verify(jordan, 'withdrawal:create', body)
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

    // One grant, one withdrawal: the same again asks again
    const next = await withdraw(jordan, body)
    expect(next.status).toBe(403)
    expect((await problemOf(next)).code).toBe('STEP_UP_REQUIRED')
  })

  it('answers INSUFFICIENT_FUNDS with nothing locked, and keeps the grant for the next try', async () => {
    const jordan = await person()
    await fundTestCustomer(t, jordan.customerId!, 50_00n)
    const key = crypto.randomUUID()
    const body = { amount: '60.00', fundingSourceId: checking }
    await verify(jordan, 'withdrawal:create', body)

    const refused = await withdraw(jordan, body, key)
    expect(refused.status).toBe(409)
    expect(await problemOf(refused)).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      detail: 'You do not have $60.00 available.',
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

  it('never answers a failed withdrawal as created once its idempotency record is purged', async () => {
    const jordan = await person()
    await fundTestCustomer(t, jordan.customerId!, 100_00n)
    const key = crypto.randomUUID()
    // The mock bank refuses an amount ending in 15
    const body = { amount: '25.15', fundingSourceId: checking }
    await verify(jordan, 'withdrawal:create', body)
    expect((await withdraw(jordan, body, key)).status).toBe(201)
    await work()
    expect((await transfersOf(jordan.customerId!))[0].state).toBe('failed')
    await t.db.delete(idempotencyRecords).where(eq(idempotencyRecords.key, key))

    await verify(jordan, 'withdrawal:create', body)
    const replay = await withdraw(jordan, body, key)

    expect(replay.status).toBe(409)
    expect((await problemOf(replay)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await transfersOf(jordan.customerId!)).toHaveLength(1)
    expect(await usdOf(jordan.customerId!)).toEqual({
      available: 100_00n,
      locked: 0n,
    })
  })

  it('needs the capability to withdraw, also with a grant', async () => {
    const body = { amount: '10.00', fundingSourceId: checking }
    const sam = await person({ verified: false })
    await verify(sam, 'withdrawal:create', body)
    const refused = await withdraw(sam, body)
    expect(refused.status).toBe(403)
    expect((await problemOf(refused)).code).toBe('IDENTITY_NOT_VERIFIED')

    const restricted = await person()
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, restricted.customerId!))
    await verify(restricted, 'withdrawal:create', body)
    const blocked = await withdraw(restricted, body)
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
    const body = { amount: '40.00', fundingSourceId: checking }
    await verify(jordan, 'withdrawal:create', body)
    const created = await transferOf(await withdraw(jordan, body))
    await work()

    const response = await read(jordan, created.id)
    const text = await response.clone().text()
    expect(await response.json()).toMatchObject({
      transfer: { state: 'in_review', final: false, failureCode: null },
      timeline: [
        { state: 'processing', title: 'Withdrawal requested', tone: 'done' },
        { state: 'in_review', title: 'In review', tone: 'attention' },
      ],
    })
    // Neither the reason nor a state the product keeps for itself
    for (const secret of [
      'SCREENING',
      'hold_route_test',
      '"held"',
      '"created"',
    ]) {
      expect(text).not.toContain(secret)
    }
  })
})

// Commission Delegated Regulation (EU) 2018/389, Article 5: the code is
// for the amount and the payee the person agreed to, and a change of either
// makes it void. See docs/adr/0023.
describe('a code for one payment', () => {
  const statusAndCode = async (response: Response) => [
    response.status,
    response.status === 201 ? null : (await problemOf(response)).code,
  ]
  const CREATED = [201, null]
  const ASKED = [403, 'STEP_UP_REQUIRED']

  /** A customer with 50 ACUSD, $50 and two addresses past their cool-off. */
  async function sender() {
    const who = await person()
    const customerId = who.customerId!
    await fundAcusdFor(who, 50_00n)
    await fundTestCustomer(t, customerId, 50_00n)
    const addressOf = async (label: string, byte: string) => {
      const { id } = await withTx(t.db, (tx) =>
        addAddress(tx, {
          customerId,
          label,
          address: `0x${byte.repeat(20)}`,
          details: OWN_WALLET,
          actor: { type: 'user', id: who.userId },
          now: clock,
          coolOffHours: 0,
        })
      )
      return id
    }
    return {
      who,
      customerId,
      mine: await addressOf('Mine', '1a'),
      other: await addressOf('Other', '2b'),
    }
  }

  it('sends what it was asked for, to the address it was asked for, once', async () => {
    const { who, customerId, mine, other } = await sender()
    const five = { amount: '5.00', destinationId: mine }
    await verify(who, 'withdrawal:create', five)

    for (const another of [
      { ...five, amount: '6.00' },
      { ...five, amount: '5.01' },
      { ...five, amount: '0.50' },
      { ...five, destinationId: other },
      { amount: '5.00', fundingSourceId: checking },
    ]) {
      expect(await statusAndCode(await withdraw(who, another))).toEqual(ASKED)
    }
    // Nothing was made and nothing was locked
    expect(await transfersOf(customerId)).toEqual([])
    expect(await usdOf(customerId)).toMatchObject({ locked: 0n })

    const sent = await withdraw(who, five)
    expect(sent.status).toBe(201)
    expect(await transferOf(sent)).toMatchObject({
      amount: '5.000000',
      destination: { id: mine },
    })
    // The same again is another payment
    expect(await statusAndCode(await withdraw(who, five))).toEqual(ASKED)
    expect(await transfersOf(customerId)).toHaveLength(1)
  })

  it('does nothing in another session of the same person, or for somebody else', async () => {
    const { who, customerId, mine } = await sender()
    const five = { amount: '5.00', destinationId: mine }
    await verify(who, 'withdrawal:create', five)

    const elsewhere = { ...who, cookie: await signIn(testAuth, who) }
    expect(await statusAndCode(await withdraw(elsewhere, five))).toEqual(ASKED)
    const stranger = await person()
    expect(await statusAndCode(await withdraw(stranger, five))).toEqual(ASKED)
    expect(await transfersOf(customerId)).toEqual([])

    expect((await withdraw(who, five)).status).toBe(201)
  })

  it('lets the request that was turned away through under its own key, and a repeat gets the same answer', async () => {
    const { who, customerId, mine, other } = await sender()
    const key = crypto.randomUUID()
    const five = { amount: '5.00', destinationId: mine }

    expect(await statusAndCode(await withdraw(who, five, key))).toEqual(ASKED)
    await verify(who, 'withdrawal:create', five)
    const sent = await withdraw(who, five, key)
    expect(sent.status).toBe(201)

    // The answer got lost: the code is spent, and the key is enough
    const repeated = await withdraw(who, five, key)
    expect(repeated.status).toBe(201)
    expect(repeated.headers.get('idempotent-replayed')).toBe('true')
    expect(await repeated.json()).toEqual(await sent.json())

    // The key does not carry another payee past the check
    const changed = await withdraw(who, { ...five, destinationId: other }, key)
    expect(await statusAndCode(changed)).toEqual([409, 'IDEMPOTENCY_CONFLICT'])
    expect(await transfersOf(customerId)).toHaveLength(1)
  })

  it('makes one transfer of ten sends at once, whatever else goes with them', async () => {
    const { who, customerId, mine, other } = await sender()
    const five = { amount: '5.00', destinationId: mine }
    await verify(who, 'withdrawal:create', five)

    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        withdraw(who, i % 2 === 0 ? five : { ...five, destinationId: other })
      ).map(async (response) => statusAndCode(await response))
    )

    expect(answers.filter(([status]) => status === 201)).toEqual([CREATED])
    expect(answers.filter(([status]) => status !== 201)).toEqual(
      Array.from({ length: 9 }, () => ASKED)
    )
    const [transfer, ...more] = await transfersOf(customerId)
    expect(more).toEqual([])
    expect(transfer).toMatchObject({ amount: 5_000000n, destinationId: mine })
  })

  it('runs out after five minutes', async () => {
    const { who, mine } = await sender()
    const five = { amount: '5.00', destinationId: mine }
    await verify(who, 'withdrawal:create', five)
    clock = new Date(clock.getTime() + 300_000)
    expect(await statusAndCode(await withdraw(who, five))).toEqual(ASKED)
  })

  it('names what it was for by a digest, and the record of the check by the grant', async () => {
    const { who, mine } = await sender()
    const five = { amount: '5.00', destinationId: mine }
    await verify(who, 'withdrawal:create', five)
    const grants = await t.db
      .select()
      .from(stepUpGrants)
      .where(eq(stepUpGrants.userId, who.userId))
    expect(grants.map(({ requestDigest }) => requestDigest)).toEqual([
      digestOf({ operationId: 'createWithdrawal', body: five }),
    ])
    const [checked] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actorId, who.userId),
          eq(auditLog.action, 'auth.step_up.verified')
        )
      )
    expect(checked.entityId).toBe(grants[0].id)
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

  // A crafted cursor with a time JavaScript reads and Postgres does not
  // used to reach the query and answer 500
  it.each([
    '-271821-04-20T00:00:00.000Z',
    '+275760-09-13T00:00:00.000Z',
    '0000-01-01T00:00:00.000Z',
  ])('refuses a crafted cursor at %s with 422', async (at) => {
    const jordan = await person()
    for (const value of [
      [at, crypto.randomUUID()],
      ['transfers', at, crypto.randomUUID()],
    ]) {
      const cursor = Buffer.from(JSON.stringify(value)).toString('base64url')
      const response = await list(jordan, { cursor })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).errors?.[0].path).toBe('cursor')
    }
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

describe('the addresses of a customer', () => {
  const address = `0x${'5e'.repeat(20)}`
  const own = { heldBy: 'self_hosted', recipient: 'self' }

  const add = (who: Person, body: unknown, key?: string) =>
    call(addDestination, 'POST', '/api/v1/destinations', {
      cookie: who.cookie,
      body,
      key,
    })

  const listOf = async (who: Person) => {
    const response = await call(
      listDestinations,
      'GET',
      '/api/v1/destinations',
      {
        cookie: who.cookie,
      }
    )
    expect(response.status).toBe(200)
    return (await response.json()) as {
      destinations: { id: string; usable: boolean; usableAfter: string }[]
      providers: { id: string; name: string }[] | null
      coolOffHours: number
    }
  }

  it('adds one behind step-up, in a cool-off of a day, and refuses a send to it until then', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    const body = {
      label: 'My wallet',
      address: address.toUpperCase().replace('0X', '0x'),
      details: own,
    }

    const challenged = await add(jordan, body, key)
    expect(await problemOf(challenged)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'destination:add',
    })

    await verify(jordan, 'destination:add', body)
    const added = await add(jordan, body, key)
    expect(added.status).toBe(201)
    const { destination } = (await added.json()) as {
      destination: {
        id: string
        address: string
        usable: boolean
        usableAfter: string
      }
    }
    expect(destination).toMatchObject({
      address: checksumAddress(address),
      usable: false,
    })
    // Kept in lower case, so one address is one row
    expect(
      await t.db
        .select({ address: withdrawalDestinations.address })
        .from(withdrawalDestinations)
        .where(eq(withdrawalDestinations.id, destination.id))
    ).toEqual([{ address }])
    expect(new Date(destination.usableAfter).getTime()).toBe(
      clock.getTime() + 24 * 3_600_000
    )
    expect(await listOf(jordan)).toEqual({
      destinations: [
        expect.objectContaining({ id: destination.id, recipientName: null }),
      ],
      providers: MOCK_COUNTERPARTIES.map(({ id, name }) => ({ id, name })),
      coolOffHours: 24,
    })

    // A send to it is refused with a code of its own, and the grant
    // for the withdrawal is kept
    await fundAcusdFor(jordan, 50_00n)
    const send = { amount: '10.000000', destinationId: destination.id }
    await verify(jordan, 'withdrawal:create', send)
    const refused = await withdraw(jordan, send)
    expect(refused.status).toBe(409)
    expect((await problemOf(refused)).code).toBe('DESTINATION_COOLING_OFF')
    expect(await transfersOf(jordan.customerId!)).toEqual([])
  })

  it('refuses an address with a typo before it asks for a code', async () => {
    const jordan = await person()
    const refused = await add(jordan, {
      label: 'Mine',
      // Ends in d in the example of EIP-55
      address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee',
      details: own,
    })
    expect(refused.status).toBe(422)
    expect((await problemOf(refused)).errors).toEqual([
      { path: 'address', message: 'This address has a typo. Copy it again.' },
    ])
    expect((await listOf(jordan)).destinations).toEqual([])
  })

  it('refuses an address that is not one, and the same address twice', async () => {
    const jordan = await person()
    const addAfterCode = async (body: unknown) => {
      await verify(jordan, 'destination:add', body)
      return add(jordan, body)
    }
    const bad = await add(jordan, {
      label: 'Mine',
      address: '0x1234',
      details: own,
    })
    expect(bad.status).toBe(422)
    expect((await problemOf(bad)).errors).toEqual([
      {
        path: 'address',
        message:
          'An address is 0x followed by 40 characters from 0 to 9 and a to f.',
      },
    ])

    expect(
      (await addAfterCode({ label: 'Mine', address, details: own })).status
    ).toBe(201)
    const twice = await addAfterCode({ label: 'Again', address, details: own })
    expect(twice.status).toBe(409)
    expect((await problemOf(twice)).code).toBe('DESTINATION_EXISTS')
  })

  it('keeps the name of another person out of the answer and out of what is kept for a replay', async () => {
    const jordan = await person()
    const key = crypto.randomUUID()
    const body = {
      label: 'A friend',
      address,
      details: {
        heldBy: 'provider',
        providerId: MOCK_COUNTERPARTIES[0].id,
        recipient: 'other',
        recipientName: 'Nadia Ferro',
      },
    }
    await verify(jordan, 'destination:add', body)
    for (let sent = 0; sent < 2; sent += 1) {
      const added = await add(jordan, body, key)
      expect(added.status).toBe(201)
      expect(await added.text()).not.toMatch(/Nadia|Ferro/)
    }
    const kept = await t.db.select().from(idempotencyRecords)
    expect(JSON.stringify(kept)).not.toMatch(/Nadia|Ferro/)
    // The code was for this name too, and the grant holds only a digest
    const grants = await t.db.select().from(stepUpGrants)
    expect(JSON.stringify(grants)).not.toMatch(/Nadia|Ferro/)
    expect(
      JSON.stringify(await t.db.select().from(auditLog), (_, value) =>
        typeof value === 'bigint' ? value.toString() : value
      )
    ).not.toMatch(/Nadia|Ferro/)
    // Their own list has it
    expect((await listOf(jordan)).destinations).toEqual([
      expect.objectContaining({
        recipientName: 'Nadia Ferro',
        details: {
          heldBy: 'provider',
          providerId: MOCK_COUNTERPARTIES[0].id,
          providerName: MOCK_COUNTERPARTIES[0].name,
          recipient: 'other',
        },
      }),
    ])
  })

  it('refuses details that are missing, meaningless or do not fit', async () => {
    const jordan = await person()
    const other = { heldBy: 'self_hosted', recipient: 'other' }
    for (const [details, path, afterCode] of [
      [undefined, /^details/, false],
      [{ ...own, providerId: 'x' }, /^details/, false],
      [{ ...own, recipientName: 'Nadia Ferro' }, /^details/, false],
      [other, /^details/, false],
      // These the route takes, and the lists behind it do not
      [{ ...other, recipientName: 'xxxxx' }, /^details\.recipientName$/, true],
      [
        { heldBy: 'provider', providerId: 'nobody', recipient: 'self' },
        /^details\.providerId$/,
        true,
      ],
    ] as const) {
      const body = { label: 'Mine', address, details }
      if (afterCode) await verify(jordan, 'destination:add', body)
      const refused = await add(jordan, body)
      expect(refused.status, JSON.stringify(details)).toBe(422)
      const problem = await problemOf(refused)
      expect(problem.errors![0].path).toMatch(path)
      expect(JSON.stringify(problem)).not.toMatch(/xxxxx|Nadia/)
    }
  })

  it('still lists the addresses when the vendor of the providers is down', async () => {
    const jordan = await person()
    const body = { label: 'Mine', address, details: own }
    await verify(jordan, 'destination:add', body)
    expect((await add(jordan, body)).status).toBe(201)
    travelRuleProvider.override({
      ...createMockTravelRule(),
      counterparties: () => Promise.reject(new Error('down')),
    })
    try {
      const list = await listOf(jordan)
      expect(list.destinations).toHaveLength(1)
      expect(list.providers).toBeNull()
      const withProvider = {
        label: 'Exchange',
        address: `0x${'5f'.repeat(20)}`,
        details: {
          heldBy: 'provider',
          providerId: MOCK_COUNTERPARTIES[0].id,
          recipient: 'self',
        },
      }
      await verify(jordan, 'destination:add', withProvider)
      expect((await add(jordan, withProvider)).status).toBe(503)
    } finally {
      travelRuleProvider.override(undefined)
    }
  })

  it('takes one off the list, and answers 404 for an address of someone else', async () => {
    const jordan = await person()
    const other = await person()
    const body = { label: 'Mine', address, details: own }
    await verify(jordan, 'destination:add', body)
    const { destination } = (await (await add(jordan, body)).json()) as {
      destination: { id: string }
    }

    const removeAs = (who: Person) =>
      call(
        removeDestination,
        'DELETE',
        `/api/v1/destinations/${destination.id}`,
        { cookie: who.cookie, params: { destinationId: destination.id } }
      )

    const notTheirs = await removeAs(other)
    expect(notTheirs.status).toBe(404)

    const removed = await removeAs(jordan)
    expect(removed.status).toBe(200)
    expect(
      ((await removed.json()) as { destination: { removedAt: string } })
        .destination.removedAt
    ).toBe(clock.toISOString())
    expect((await listOf(jordan)).destinations).toEqual([])
    // Removing it again changes nothing
    expect((await removeAs(jordan)).status).toBe(200)
  })
})
