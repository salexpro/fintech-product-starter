import type { Role } from '~domain/authz/roles'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { ROUTE_CONTRACT, type RouteContext } from '~server/http/define-route'
import type { RouteContract } from '~server/http/contract'
import {
  createTestUser,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import type { TestDb } from '~test/setup/test-db'

/** A route as its file exports it. */
export type Route = ((
  request: Request,
  context: RouteContext
) => Promise<Response>) & { readonly [ROUTE_CONTRACT]: RouteContract }

/** Someone who is signed in. */
export interface Caller {
  id: string
  cookie: string
}

/** A new user with these roles and a second factor, signed in. */
export async function signedIn(
  t: TestDb,
  testAuth: TestAuth,
  roles: Role[] = []
): Promise<Caller> {
  const totpSecret = `test-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, { totpSecret })
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return { id: user.id, cookie: await signIn(testAuth, user) }
}

export interface Ask {
  params?: Record<string, string>
  body?: unknown
  /** The idempotency key. A new one by default. */
  key?: string
}

/** Calls a route the way Next.js does, for a person who is signed in. */
export function callRoute(
  route: Route,
  who: Caller,
  { params = {}, body, key = crypto.randomUUID() }: Ask = {}
): Promise<Response> {
  const { path, method } = route[ROUTE_CONTRACT]
  const url = path.replace(/\{(\w+)\}/g, (_, name: string) => params[name])
  return route(
    new Request(`${TEST_ORIGIN}${url}`, {
      method,
      headers: {
        origin: TEST_ORIGIN,
        cookie: who.cookie,
        [IDEMPOTENCY_KEY_HEADER]: key,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve(params) }
  )
}
