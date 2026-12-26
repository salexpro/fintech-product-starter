import { sql } from 'drizzle-orm'

import type { StepUpScope } from '~domain/step-up/policy'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { ApprovedRequest } from '~server/auth/step-up-target'
import { ROUTE_CONTRACT } from '~server/http/define-route'
import { setRouteRuntime, type RouteRuntime } from '~server/http/runtime'
import { runBackgroundWork } from '~server/work/run'
import {
  callAuth,
  cookiesOf,
  createTestAuth,
  createTestUser,
  sessionOf,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { giveGrant } from '~test/setup/test-step-up'

import type { Route } from './route-caller'

const MINUTE = 60_000

/** An address nobody else has, so that no test meets the limit of another. */
const anyAddress = () =>
  `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 256)).join('.')}`

/** A customer who can sign in, with everything a test says about them. */
export interface Account {
  id: string
  email: string
  password: string
  totpSecret: string | undefined
  customerId: string
}

/**
 * People who sign in through the real identity provider, on a clock that a
 * test can push ahead of the real one: Better Auth reads the real one.
 */
export function createRecoveryHarness(
  t: TestDb,
  runtime: Partial<RouteRuntime> = {}
) {
  const testAuth: TestAuth = createTestAuth(t)
  let ahead = 0
  const now = () => new Date(Date.now() + ahead)
  // By descriptor, so that a getter of the test is asked each time
  setRouteRuntime(
    Object.defineProperties(
      {
        databaseConfigured: true,
        db: t.db,
        auth: testAuth.adapter,
        stepUpEnforcement: 'on',
        recoveryHoldHours: 24,
        now,
      },
      Object.getOwnPropertyDescriptors(runtime)
    )
  )

  async function account(
    options: { totpSecret?: string | null } = {}
  ): Promise<Account> {
    const totpSecret =
      options.totpSecret === null
        ? undefined
        : (options.totpSecret ?? `secret-${crypto.randomUUID()}`)
    const user = await createTestUser(testAuth, t, { totpSecret })
    const { id: customerId } = await createTestCustomer(t, { userId: user.id })
    return { ...user, totpSecret, customerId }
  }

  /**
   * Calls a route as a browser would, with these cookies. A body that is a
   * stream goes as it comes.
   */
  function send(
    route: Route,
    options: {
      body?: unknown
      cookie?: string
      key?: string
      headers?: HeadersInit
      params?: Record<string, string>
    } = {}
  ): Promise<Response> {
    const { path, method } = route[ROUTE_CONTRACT]
    const headers = new Headers(options.headers)
    headers.set('origin', TEST_ORIGIN)
    if (!headers.has('x-forwarded-for')) {
      headers.set('x-forwarded-for', anyAddress())
    }
    if (options.cookie) headers.set('cookie', options.cookie)
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
    if (options.body !== undefined) {
      headers.set('content-type', 'application/json')
    }
    const { params = {} } = options
    const url = path.replace(/\{(\w+)\}/g, (_, name: string) => params[name])
    const { body } = options
    return route(
      new Request(`${TEST_ORIGIN}${url}`, {
        method,
        headers,
        body:
          body === undefined || body instanceof ReadableStream
            ? body
            : JSON.stringify(body),
        duplex: 'half',
      } as RequestInit),
      { params: Promise.resolve(params) }
    )
  }

  return {
    testAuth,
    now,
    /** Moves the app's clock ahead. */
    pass(minutes: number) {
      ahead += minutes * MINUTE
    },
    /** Puts it back. After each test, also one that failed on the way. */
    onTime() {
      ahead = 0
    },
    account,
    signIn: (who: Account) => signIn(testAuth, who),
    /** The right password, and no code yet: the cookie of that sign-in. */
    async givePassword(who: { email: string; password: string }) {
      const response = await callAuth(testAuth, '/sign-in/email', {
        body: { email: who.email, password: who.password },
      })
      return { status: response.status, cookie: cookiesOf(response) }
    },
    /** Whether a cookie still carries a session. */
    async isSignedIn(cookie: string) {
      const headers = new Headers({ cookie, origin: TEST_ORIGIN })
      return (await testAuth.adapter.getSession(headers)) !== null
    },
    cookieOf: (response: Response) => cookiesOf(response),
    send,
    /** The same with a fresh code, given for this very request. */
    async sendWithCode(
      route: Route,
      options: { body?: Record<string, unknown>; cookie: string; key?: string }
    ) {
      const scope = route[ROUTE_CONTRACT].stepUp as StepUpScope
      const request: ApprovedRequest = { body: options.body }
      await giveGrant(t.db, {
        ...(await sessionOf(testAuth, options)),
        now: now(),
        scope,
        request,
      })
      return send(route, options)
    },
    /** Runs what waits in the background, also what was put off until now. */
    async work(
      options: { isDue?: boolean } = {}
    ): Promise<Awaited<ReturnType<typeof runBackgroundWork>>> {
      if (options.isDue) {
        // The database's own clock does not move with the app's
        await t.db.execute(
          sql`update outbox_events set next_attempt_at = now() where status = 'pending'`
        )
      }
      return runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: `test:${crypto.randomUUID()}`,
      })
    },
  }
}

/** What a refusal says, without what differs from call to call. */
export async function answerOf(response: Response) {
  const body = (await response.json()) as Record<string, unknown>
  delete body.requestId
  return { status: response.status, ...body }
}

/** The secret an authenticator app reads from its otpauth address. */
export const secretIn = (uri: string) =>
  Buffer.from(base32Bytes(new URL(uri).searchParams.get('secret')!)).toString()

/** The bytes of a base32 text without padding, as authenticator apps read it. */
function base32Bytes(text: string): Uint8Array {
  const symbols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...text.replace(/=+$/, '')]
    .map((symbol) => symbols.indexOf(symbol).toString(2).padStart(5, '0'))
    .join('')
  return Uint8Array.from(bits.match(/.{8}/g)!, (byte) =>
    Number.parseInt(byte, 2)
  )
}
