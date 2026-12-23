import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ROLES, type Role } from '~domain/authz/roles'
import { customerAccountCode } from '~domain/ledger/accounts'
import { depositInitiated } from '~domain/ledger/templates'
import type { Problem } from '~lib/api/problem'
import type { components } from '~lib/api/schema.gen'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { ledgerAccounts, ledgerBalances } from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { onPostgres } from '~test/setup/test-ledger'
import { postJournals as post } from '~test/setup/test-ledger'

import { GET as getLedgerHealth } from './health/route'
import { GET as getJournal } from './journals/[journalId]/route'
import { GET as listJournals } from './journals/route'

// The ledger routes of the ops console, on a real database. They only
// read, so every journal here is posted the way the app posts one.

type Handler = (request: Request, context: RouteContext) => Promise<Response>
type LedgerHealth = components['schemas']['LedgerHealth']
type Journal = components['schemas']['Journal']
type JournalSummary = components['schemas']['JournalSummary']
type JournalPage = { journals: JournalSummary[]; nextCursor: string | null }

const handlers: Record<string, Handler> = {
  getLedgerHealth,
  listJournals,
  getJournal,
}

let t: TestDb
let testAuth: TestAuth
let reviewer: { cookie: string }

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => new Date(),
  })
  reviewer = await person(['ops_reviewer'])
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

async function person(roles: Role[] = []) {
  const user = await createTestUser(testAuth, t)
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return { id: user.id, cookie: await signIn(testAuth, user) }
}

function call(
  operationId: string,
  options: {
    cookie?: string
    params?: Record<string, string>
    query?: Record<string, string>
  } = {}
) {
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
  return handlers[operationId](
    new Request(`${TEST_ORIGIN}${path}${search}`, { headers }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

async function journals(query: Record<string, string>) {
  const response = await call('listJournals', {
    cookie: reviewer.cookie,
    query,
  })
  expect(response.status).toBe(200)
  return (await response.json()) as JournalPage
}

/** A funded customer: two journals, deposit.initiated and deposit.settled. */
async function fundedCustomer(cents = 100_00n) {
  const customer = await createTestCustomer(t)
  const funding = await fundTestCustomer(t, customer.id, cents)
  return { ...customer, funding }
}

describe('every role against every ledger route', () => {
  const reads = {
    customer: 403,
    ops_reviewer: 200,
    ops_admin: 200,
    auditor: 200,
    'no role': 403,
  }

  it('covers every ledger route', () => {
    expect(
      contracts
        .filter((contract) => contract.path.startsWith('/api/ops/v1/ledger'))
        .map((contract) => contract.operationId)
        .sort()
    ).toEqual(['getJournal', 'getLedgerHealth', 'listJournals'])
  })

  it.each(['getLedgerHealth', 'listJournals', 'getJournal'])(
    '%s, as every role',
    async (operationId) => {
      const customer = await fundedCustomer()
      const { journals: posted } = await journals({
        account: customerAccountCode(customer.id),
      })
      for (const role of [...ROLES, 'no role' as const]) {
        const caller = await person(role === 'no role' ? [] : [role])
        const response = await call(operationId, {
          cookie: caller.cookie,
          params: { journalId: posted[0].id },
        })
        expect(response.status, role).toBe(reads[role])
        if (reads[role] === 403) {
          expect((await problemOf(response)).code).toBe('FORBIDDEN')
        }
      }
    }
  )
})

describe('GET /api/ops/v1/ledger/health', () => {
  it('says the ledger balances', async () => {
    await fundedCustomer(250_00n)
    const healthy = (await (
      await call('getLedgerHealth', { cookie: reviewer.cookie })
    ).json()) as LedgerHealth
    expect(healthy).toEqual({
      balanced: true,
      summary: `The ledger balances, and every ${onPostgres ? 'cached balance' : 'balance in TigerBeetle'} agrees with its entries.`,
      assetImbalances: [],
      unbalancedJournals: [],
      balanceMismatches: [],
      // Nothing has compared the two yet
      ...(!onPostgres && {
        tigerBeetle: { comparedAt: null, differences: [] },
      }),
    })
  })

  // Nobody can change a balance in TigerBeetle. What can differ there is in
  // src/server/ledger/tigerbeetle/post.integration.test.ts
  it.runIf(onPostgres)(
    'reports a cached balance its entries disagree with',
    async () => {
      const customer = await fundedCustomer(250_00n)
      // A write that went around post(): the cache says one cent more
      const code = customerAccountCode(customer.id)
      const [account] = await t.db
        .select({ id: ledgerAccounts.id })
        .from(ledgerAccounts)
        .where(eq(ledgerAccounts.code, code))
      const row = and(
        eq(ledgerBalances.accountId, account.id),
        eq(ledgerBalances.asset, 'USD'),
        eq(ledgerBalances.bucket, 'available')
      )
      await t.db
        .update(ledgerBalances)
        .set({ amount: sql`${ledgerBalances.amount} + 1` })
        .where(row)
      try {
        const response = await call('getLedgerHealth', {
          cookie: reviewer.cookie,
        })
        expect(response.status).toBe(200)
        const drifted = (await response.json()) as LedgerHealth
        expect(drifted.balanced).toBe(false)
        expect(drifted.summary).toContain(
          '1 cached balance disagrees with the entries'
        )
        expect(drifted.assetImbalances).toEqual([])
        expect(drifted.balanceMismatches).toEqual([
          {
            account: { code, name: 'Customer' },
            asset: 'USD',
            bucket: { code: 'available', name: 'Available' },
            cached: '250.01',
            entries: '250.00',
            description: `The cache says ${code} holds 250.01 USD in Available, and its entries add up to 250.00 USD.`,
          },
        ])
      } finally {
        await t.db
          .update(ledgerBalances)
          .set({ amount: sql`${ledgerBalances.amount} - 1` })
          .where(row)
      }
    }
  )
})

describe('GET /api/ops/v1/ledger/journals', () => {
  it('lists newest first, and walks the pages once each', async () => {
    const customer = await fundedCustomer()
    const account = customerAccountCode(customer.id)

    const seen: JournalSummary[] = []
    let cursor: string | null = null
    do {
      const page: JournalPage = await journals({
        account,
        limit: '1',
        ...(cursor ? { cursor } : {}),
      })
      seen.push(...page.journals)
      cursor = page.nextCursor
    } while (cursor)

    // Posted in one transaction, they share a time and come by id
    expect(seen.map((journal) => journal.kind).sort()).toEqual([
      'deposit.initiated',
      'deposit.settled',
    ])
    expect(new Set(seen.map((journal) => journal.id)).size).toBe(2)
    const settled = seen.find((journal) => journal.kind === 'deposit.settled')
    expect(settled).toMatchObject({
      reference: customer.funding,
      reversesJournalId: null,
      // A deposit of 100.00: the journal posts it to two pairs of
      // accounts, and the list shows it once
      amounts: [{ asset: 'USD', amount: '100.00' }],
    })
  })

  it('narrows by kind, by the first word of a kind, by reference and by account', async () => {
    const one = await fundedCustomer()
    const other = await fundedCustomer()
    const { journals: ofOne } = await journals({
      account: customerAccountCode(one.id),
    })
    const reference = ofOne[0].reference
    const kinds = async (query: Record<string, string>) =>
      (
        await journals({ account: customerAccountCode(one.id), ...query })
      ).journals
        .map((journal) => journal.kind)
        .sort()

    expect(await kinds({})).toEqual(['deposit.initiated', 'deposit.settled'])
    expect(await kinds({ kind: 'deposit.settled' })).toEqual([
      'deposit.settled',
    ])
    expect(await kinds({ kind: 'deposit' })).toEqual([
      'deposit.initiated',
      'deposit.settled',
    ])
    expect(await kinds({ kind: 'withdrawal' })).toEqual([])
    // A prefix that is not a whole word matches nothing
    expect(await kinds({ kind: 'dep' })).toEqual([])

    const byReference = await journals({ reference })
    expect(byReference.journals).toHaveLength(2)
    expect(
      byReference.journals.every((journal) => journal.reference === reference)
    ).toBe(true)

    const byOther = await journals({ account: customerAccountCode(other.id) })
    expect(
      byOther.journals.some((journal) => journal.reference === reference)
    ).toBe(false)
  })

  it('refuses a cursor it did not write, and an account that is not one', async () => {
    for (const query of <Record<string, string>[]>[
      { cursor: 'nope' },
      { account: 'bank' },
      { kind: 'Deposit Settled' },
    ]) {
      const response = await call('listJournals', {
        cookie: reviewer.cookie,
        query,
      })
      expect(response.status).toBe(422)
    }
  })
})

describe('GET /api/ops/v1/ledger/journals/{journalId}', () => {
  it('shows the entries, debits first, with account and bucket in words, and the journal that undid it', async () => {
    const customer = await createTestCustomer(t)
    const input = {
      transferId: crypto.randomUUID(),
      customerId: customer.id,
      amount: 42_50n,
    }
    const [original, revert] = await withTx(t.db, (tx) =>
      post(tx, depositInitiated(input), depositInitiated.revert(input))
    )

    const response = await call('getJournal', {
      cookie: reviewer.cookie,
      params: { journalId: original.journal.id },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as Journal
    expect(body).toMatchObject({
      id: original.journal.id,
      kind: 'deposit.initiated',
      reference: input.transferId,
      reversesJournalId: null,
      reversedBy: revert.journal.id,
    })
    expect(body.entries).toEqual([
      {
        account: {
          code: 'plat:bank',
          name: 'Cash at the partner bank',
          kind: 'platform',
          customerId: null,
        },
        bucket: { code: 'pending', name: 'Pending' },
        asset: 'USD',
        amount: '42.50',
        side: 'debit',
      },
      {
        account: {
          code: customerAccountCode(customer.id),
          name: 'Customer',
          kind: 'customer',
          customerId: customer.id,
        },
        bucket: { code: 'pending', name: 'Pending' },
        asset: 'USD',
        amount: '42.50',
        side: 'credit',
      },
    ])

    const undo = (await (
      await call('getJournal', {
        cookie: reviewer.cookie,
        params: { journalId: revert.journal.id },
      })
    ).json()) as Journal
    expect(undo).toMatchObject({
      kind: 'deposit.initiated.reverted',
      reversesJournalId: original.journal.id,
      reversedBy: null,
    })
  })

  it('answers 404 for a journal that does not exist', async () => {
    const response = await call('getJournal', {
      cookie: reviewer.cookie,
      params: { journalId: crypto.randomUUID() },
    })
    expect(response.status).toBe(404)
    expect((await problemOf(response)).code).toBe('NOT_FOUND')
  })
})
