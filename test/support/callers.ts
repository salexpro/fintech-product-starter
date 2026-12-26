import type { Role } from '~domain/authz/roles'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { components } from '~lib/api/schema.gen'
import { issueGrant } from '~server/auth/step-up-grants'
import { stepUpTarget } from '~server/auth/step-up-target'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { ROUTE_CONTRACT } from '~server/http/define-route'
import {
  createTestCustomer,
  type TestCustomerOptions,
} from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'

import { createMemoryAuth } from './memory-auth'
import type { Ask, Route } from './route-caller'

const ORIGIN = 'http://localhost:3000'

/** Someone who is signed in. */
export interface Person {
  id: string
  name: string
  sessionId: string
  headers: Headers
}

/**
 * Staff and customers who are signed in, and a way to call a route as one of
 * them. Their sessions are kept in memory, so making one costs nothing.
 */
export function createCallers(t: () => TestDb, now: () => Date) {
  const memory = createMemoryAuth()

  function signedIn(name: string): Person {
    const user = memory.addUser({ name, twoFactorEnabled: true })
    const { headers, session } = memory.signIn(user.id)
    return { id: user.id, name, sessionId: session.id, headers }
  }

  async function staff(name: string, roles: Role[]): Promise<Person> {
    const person = signedIn(name)
    await withTx(t().db, (tx) =>
      setRoles(tx, { userId: person.id, roles, grantedBy: 'test' })
    )
    return person
  }

  async function customer(
    options: Omit<TestCustomerOptions, 'userId'> = {}
  ): Promise<Person & { customerId: string }> {
    const person = signedIn('Jordan Reyes')
    const { id } = await createTestCustomer(t(), {
      ...options,
      userId: person.id,
    })
    return { ...person, customerId: id }
  }

  function call(
    route: Route,
    who: Person,
    { params = {}, body, key = crypto.randomUUID() }: Ask = {}
  ): Promise<Response> {
    const { path, method } = route[ROUTE_CONTRACT]
    const headers = new Headers(who.headers)
    headers.set('origin', ORIGIN)
    headers.set(IDEMPOTENCY_KEY_HEADER, key)
    if (body !== undefined) headers.set('content-type', 'application/json')
    const url = path.replace(/\{(\w+)\}/g, (_, name: string) => params[name])
    return route(
      new Request(`${ORIGIN}${url}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: Promise.resolve(params) }
    )
  }

  /** The same with a fresh code, given for this very request. */
  async function callWithCode(
    route: Route,
    who: Person,
    ask: Ask = {}
  ): Promise<Response> {
    await giveCode(route, who, ask)
    return call(route, who, ask)
  }

  /** A code as the person would enter it, good for this request. */
  async function giveCode(route: Route, who: Person, ask: Ask = {}) {
    const { stepUp } = route[ROUTE_CONTRACT]
    if (!stepUp) throw new Error('This route asks for no code')
    const { issued } = await issueGrant(t().db, {
      ...stepUpTarget(stepUp, {
        params: ask.params,
        body: ask.body as Record<string, unknown>,
      }),
      userId: who.id,
      sessionId: who.sessionId,
      evidence: {
        method: 'totp',
        verifiedAt: now(),
        reference: crypto.randomUUID(),
      },
      now: now(),
    })
    if (!issued) throw new Error('The code gave no grant')
  }

  return { auth: memory.adapter, staff, customer, call, callWithCode, giveCode }
}

/** What a refusal says, with its status. */
export const refusalOf = async (response: Response) => ({
  ...((await response.json()) as components['schemas']['Problem']),
  status: response.status,
})
