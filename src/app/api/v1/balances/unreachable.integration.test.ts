import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import type { Role } from '~domain/authz/roles'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { chooseLedgerStore } from '~server/ledger/choice'
import { closeLedger } from '~server/ledger/tigerbeetle/client'
import {
  createTestAuth,
  createTestUser,
  signIn,
  TEST_ORIGIN,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as getHealth } from '../../health/route'
import { GET as getLedgerHealth } from '../../ops/v1/ledger/health/route'
import { GET as listBalances } from './route'

// The reads of a ledger in TigerBeetle, while there is none at its address

vi.stubEnv('LEDGER_STORE', 'tigerbeetle')
vi.stubEnv('TIGERBEETLE_ADDRESSES', '127.0.0.1:1')
vi.stubEnv('TIGERBEETLE_CLUSTER_ID', '0')

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  await chooseLedgerStore(t.db, 'tigerbeetle')
})
afterAll(async () => {
  closeLedger()
  setRouteRuntime(undefined)
  await t.close()
})

it.each<
  [string, Role, (request: Request, context: RouteContext) => Promise<Response>]
>([
  ['/api/v1/balances', 'customer', listBalances],
  ['/api/ops/v1/ledger/health', 'ops_reviewer', getLedgerHealth],
])('answers 503 with a problem document: %s', async (path, role, get) => {
  const auth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: auth.adapter,
    now: () => new Date(),
  })
  const user = await createTestUser(auth, t)
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: user.id, roles: [role], grantedBy: 'test' })
  )
  const cookie = await signIn(auth, user)

  const response = await get(
    new Request(`${TEST_ORIGIN}${path}`, { headers: { cookie } }),
    { params: Promise.resolve({}) }
  )

  expect(response.status).toBe(503)
  expect(response.headers.get('content-type')).toBe('application/problem+json')
  expect(response.headers.get('retry-after')).toBe('5')
  expect(await response.json()).toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
})

it('says so in the health check, soon and with no name or address', async () => {
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    now: () => new Date(),
  })
  const askedAt = performance.now()
  const response = await getHealth(new Request(`${TEST_ORIGIN}/api/health`), {
    params: Promise.resolve({}),
  })
  expect(performance.now() - askedAt).toBeLessThan(2_000)
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({
    type: 'about:blank',
    title: 'Service Unavailable',
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
    detail: 'The ledger cannot be reached.',
    requestId: expect.any(String),
    retryAfterSeconds: 5,
    ledger: 'unreachable',
  })
})
