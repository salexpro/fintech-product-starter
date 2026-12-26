import { isoCBOR } from '@simplewebauthn/server/helpers'
import { and, eq, sql } from 'drizzle-orm'
import type { Pool } from 'pg'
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

import { MAX_PASSKEYS } from '~domain/passkeys/passkey'
import { requestDigest } from '~domain/step-up/digest'
import type { StepUpScope } from '~domain/step-up/policy'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { siteConfig } from '~lib/site'
import {
  auditLog,
  authPasskey,
  authPasskeyChallenge,
  authSession,
  authTwoFactor,
  authUser,
  stepUpGrants,
} from '~server/db/schema'
import {
  createDb,
  createPool,
  IMMEDIATE_POOL_MAX,
  type Db,
} from '~server/db/client'
import { setRouteRuntime } from '~server/http/runtime'
import {
  callAuth,
  cookiesOf,
  createTestAuth,
  createTestUser,
  currentTotp,
  sessionHeaders,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  softwarePasskey,
  type Ceremony,
  type SoftwarePasskey,
} from '~test/support/webauthn'

import { PATCH as renameRoute } from '../../../app/api/v1/me/passkeys/[passkeyId]/route'
import { POST as removeRoute } from '../../../app/api/v1/me/passkeys/[passkeyId]/remove/route'
import { POST as enrolOptionsRoute } from '../../../app/api/v1/me/passkeys/options/route'
import {
  GET as listRoute,
  POST as addRoute,
} from '../../../app/api/v1/me/passkeys/route'
import { GET as methodsRoute } from '../../../app/api/v1/step-up/methods/route'
import { POST as stepUpOptionsRoute } from '../../../app/api/v1/step-up/passkey/options/route'
import { POST as verifyRoute } from '../../../app/api/v1/step-up/verify/route'
import { POST as withdrawRoute } from '../../../app/api/v1/withdrawals/route'
import type { ApprovedRequest } from '../step-up-target'
import { PASSKEY_SIGN_IN_FAILED } from './served-endpoints'

// Passkeys through the app's own routes and Better Auth's sign-in, on a
// real database, answered by an authenticator in software that signs
// for real (test/support/webauthn.ts). Each refusal below differs from
// the one that works in one thing, and the signature is valid over it.

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

let t: TestDb
let testAuth: TestAuth
let immediatePool: Pool
let immediateDb: Db
let clock = new Date()

const testAuthOf = (options: Parameters<typeof createTestAuth>[1] = {}) =>
  createTestAuth(t, { immediateDb, ...options })

const runtime = (stepUpEnforcement: 'on' | 'off' = 'on') =>
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    immediateDb,
    auth: testAuth.adapter,
    stepUpEnforcement,
    now: () => clock,
  })

beforeAll(async () => {
  // The pools an instance has: requests that race must do with them
  t = await createTestDb({ poolMax: 5 })
  immediatePool = createPool(t.url, { max: IMMEDIATE_POOL_MAX })
  immediateDb = createDb(immediatePool)
  testAuth = testAuthOf()
})

afterAll(async () => {
  await immediatePool.end()
  await t.close()
})

beforeEach(() => {
  clock = new Date()
  demo.on = false
  runtime()
})

afterEach(() => setRouteRuntime(undefined))

const later = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000)
}

interface Person {
  id: string
  email: string
  password: string
  totpSecret: string
  cookie: string
}

async function person(): Promise<Person> {
  const totpSecret = `passkey-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, { totpSecret })
  return {
    id: user.id,
    email: user.email,
    password: user.password,
    totpSecret,
    cookie: await signIn(testAuth, user),
  }
}

type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>

function call(
  handler: Handler,
  who: { cookie: string },
  options: {
    method?: string
    body?: unknown
    params?: Record<string, string>
    key?: string
    /** The address the request is sent to. */
    sentTo?: string
  } = {}
) {
  const { method = 'POST', body, params = {}, sentTo = TEST_ORIGIN } = options
  const headers = sessionHeaders(who.cookie)
  headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  if (body !== undefined) headers.set('content-type', 'application/json')
  return handler(
    new Request(`${sentTo}/api/v1/under-test`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve(params) }
  )
}

const codeOf = async (response: Response) =>
  ((await response.json()) as Problem).code

/** A withdrawal, as its form asks a code for it and then sends it. */
const sending = (amount: string, to = 'bank_1'): ApprovedRequest => ({
  body: { amount, fundingSourceId: to },
})
const FIVE = sending('5.00')

/** Verifies with the authenticator app, with a code not used before. */
async function verifyByCode(who: Person, scope: StepUpScope) {
  later(30)
  const response = await call(verifyRoute, who, {
    body: {
      scope,
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
  expect(response.status).toBe(200)
}

interface EnrolOptions {
  challengeId: string
  options: { challenge: string; rp: { id: string }; [key: string]: unknown }
}

async function startEnrolment(who: Person): Promise<EnrolOptions> {
  await verifyByCode(who, 'passkey:add')
  const response = await call(enrolOptionsRoute, who)
  expect(response.status).toBe(200)
  return (await response.json()) as EnrolOptions
}

const add = (
  who: { cookie: string },
  start: EnrolOptions,
  passkey: SoftwarePasskey,
  ceremony?: Ceremony
) =>
  call(addRoute, who, {
    body: {
      challengeId: start.challengeId,
      response: passkey.create(start.options, ceremony),
    },
  })

/** A person with a passkey the app enrolled, and its id. */
async function enrolled(options?: { synced?: boolean }) {
  const who = await person()
  const passkey = softwarePasskey(options)
  const response = await add(who, await startEnrolment(who), passkey)
  expect(response.status).toBe(201)
  const body = (await response.json()) as { passkey: { id: string } }
  return { who, passkey, passkeyId: body.passkey.id }
}

interface StepUpOptions {
  challengeId: string
  options: { challenge: string; rpId: string; [key: string]: unknown }
}

/** What an answer is for, when a test does not say: a withdrawal of 5.00. */
interface AskedFor {
  scope?: StepUpScope
  request?: ApprovedRequest
}

async function startStepUp(
  who: { cookie: string },
  { scope = 'withdrawal:create', request = FIVE }: AskedFor = {}
): Promise<StepUpOptions> {
  const response = await call(stepUpOptionsRoute, who, {
    body: { scope, request },
  })
  expect(response.status).toBe(200)
  return (await response.json()) as StepUpOptions
}

const answer = (
  who: { cookie: string },
  start: StepUpOptions,
  passkey: SoftwarePasskey,
  ceremony: Ceremony & AskedFor & { sentTo?: string } = {}
) =>
  call(verifyRoute, who, {
    sentTo: ceremony.sentTo,
    body: {
      scope: ceremony.scope ?? 'withdrawal:create',
      request: ceremony.request ?? FIVE,
      method: 'passkey',
      challengeId: start.challengeId,
      response: passkey.get(start.options, ceremony),
    },
  })

/** The digest a grant for a withdrawal has to hold, worked out here. */
const digestOf = ({ body }: ApprovedRequest) =>
  requestDigest({ operationId: 'createWithdrawal', body })

const grantsOf = (userId: string) =>
  t.db
    .select()
    .from(stepUpGrants)
    .where(
      and(eq(stepUpGrants.userId, userId), eq(stepUpGrants.method, 'passkey'))
    )

const challengeRows = (id: string) =>
  t.db
    .select()
    .from(authPasskeyChallenge)
    .where(eq(authPasskeyChallenge.id, id))

const passkeysOf = (userId: string) =>
  t.db.select().from(authPasskey).where(eq(authPasskey.userId, userId))

const sessionsOf = (userId: string) =>
  t.db.select().from(authSession).where(eq(authSession.userId, userId))

/** Refused as a proof that did not hold, with no grant made. */
async function expectRefused(response: Response, userId: string) {
  expect(response.status).toBe(422)
  expect(await codeOf(response)).toBe('STEP_UP_FAILED')
  expect(await grantsOf(userId)).toEqual([])
}

/**
 * A certificate made for this test, whose key was thrown away. It names
 * http://crl.example.org/list.crl as its revocation list.
 */
const certificate = new Uint8Array(
  Buffer.from(
    'MIIBkDCCATagAwIBAgIUVFzS9NnVtkJpM6YcqEKmxk1cKqIwCgYIKoZIzj0EAwIwFDES' +
      'MBAGA1UEAwwJVGVzdCBvbmx5MCAXDTI2MTIyMTIwNDkzNFoYDzIxMjYxMTI3MjA0OTM0' +
      'WjAUMRIwEAYDVQQDDAlUZXN0IG9ubHkwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARe' +
      'X9LNTEoG5rNiJWxvfWLgv1ewV5ed1fzs7YOyKG9HQyEf00yz17zEOZiDrrAumai8NCKW' +
      'ZXbdwj+SfdUaLAkEo2QwYjAdBgNVHQ4EFgQU5/Cw1KfcAlPzammopx1EiGQ2Q3AwDwYD' +
      'VR0TAQH/BAUwAwEB/zAwBgNVHR8EKTAnMCWgI6Ahhh9odHRwOi8vY3JsLmV4YW1wbGUu' +
      'b3JnL2xpc3QuY3JsMAoGCCqGSM49BAMCA0gAMEUCIQClscGejkm/edlPHwr+dtl29jJD' +
      'v8t2w6IEMv8/NbGCnwIgfUXXcWS1o2KGps5iLnsHb99H8mYWEDRR/frf9Frzp6o=',
    'base64'
  )
)

describe('a step-up with a passkey', () => {
  it('makes one grant from one assertion', async () => {
    const { who, passkey } = await enrolled()
    const start = await startStepUp(who)
    const asked = clock
    later(20)

    const response = await answer(who, start, passkey)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      scope: 'withdrawal:create',
      method: 'passkey',
      // Counted from the challenge, twenty seconds ago
      expiresAt: new Date(asked.getTime() + 300_000).toISOString(),
      singleUse: true,
    })
    const [session] = await sessionsOf(who.id)
    expect(await grantsOf(who.id)).toEqual([
      expect.objectContaining({
        scope: 'withdrawal:create',
        requestDigest: digestOf(FIVE),
        sessionId: session.id,
        verifiedAt: asked,
        evidenceRef: `webauthn:${start.challengeId}`,
      }),
    ])

    // The same answer again
    const again = await answer(who, start, passkey)
    expect(again.status).toBe(422)
    expect(await grantsOf(who.id)).toHaveLength(1)
  })

  it('has the device sign the request: its digest is the end of the challenge', async () => {
    const { who } = await enrolled()
    const signedFor = async (asked?: AskedFor) =>
      Buffer.from(
        (await startStepUp(who, asked)).options.challenge,
        'base64url'
      )

    const five = await signedFor()
    expect(five).toHaveLength(64)
    expect(five.toString('hex', 32)).toBe(digestOf(FIVE))
    const six = await signedFor({ request: sending('6.00') })
    expect(six.toString('hex', 32)).toBe(digestOf(sending('6.00')))
    // Random before it, or one answer could be used again
    const again = await signedFor()
    expect(again.toString('hex', 0, 32)).not.toBe(five.toString('hex', 0, 32))
    expect(again.toString('hex', 32)).toBe(digestOf(FIVE))
    // Nothing to name where a code covers more than one request
    expect(await signedFor({ scope: 'security:change' })).toHaveLength(32)
  })

  it.each([
    ['amount', sending('6.00')],
    ['payee', sending('5.00', 'bank_2')],
  ])(
    'gives nothing for another %s, and the answer is used up',
    async (_, other) => {
      const { who, passkey } = await enrolled()
      const start = await startStepUp(who)
      await expectRefused(
        await answer(who, start, passkey, { request: other }),
        who.id
      )
      expect(await challengeRows(start.challengeId)).toEqual([])
      await expectRefused(await answer(who, start, passkey), who.id)
    }
  )

  it('does not take what a device signed for one payment as the answer for another', async () => {
    const { who, passkey } = await enrolled()
    const five = await startStepUp(who)
    const six = await startStepUp(who, { request: sending('6.00') })
    // Both are open, both are this person's, and only one was signed
    await expectRefused(
      await answer(
        who,
        { challengeId: six.challengeId, options: five.options },
        passkey,
        { request: sending('6.00') }
      ),
      who.id
    )
  })

  it('lets the payment that was signed through, and no other', async () => {
    const { who, passkey } = await enrolled()
    const { id } = await createTestCustomer(t, { userId: who.id })
    await fundTestCustomer(t, id, 50_00n)
    const five = sending('5.00', 'fs_demo_checking')
    const withdraw = ({ body }: ApprovedRequest) =>
      call(withdrawRoute, who, { body })
    const start = await startStepUp(who, { request: five })
    expect((await answer(who, start, passkey, { request: five })).status).toBe(
      200
    )

    for (const other of [
      sending('6.00', 'fs_demo_checking'),
      sending('5.00', 'fs_demo_savings'),
    ]) {
      const refused = await withdraw(other)
      expect(refused.status).toBe(403)
      expect(await codeOf(refused)).toBe('STEP_UP_REQUIRED')
    }
    const sent = await withdraw(five)
    expect(sent.status).toBe(201)
    expect(await sent.json()).toMatchObject({
      transfer: { amount: '5.00', fundingSource: { id: 'fs_demo_checking' } },
    })
    expect(await codeOf(await withdraw(five))).toBe('STEP_UP_REQUIRED')
  })

  it.each<[string, ApprovedRequest | undefined, string]>([
    ['names no request', undefined, 'request'],
    [
      'names one its route would not take',
      { body: { amount: '5.00' } },
      'request.body',
    ],
  ])('makes no challenge for somebody who %s', async (_, request, path) => {
    const { who } = await enrolled()
    const response = await call(stepUpOptionsRoute, who, {
      body: { scope: 'withdrawal:create', request },
    })
    expect(response.status).toBe(422)
    const problem = (await response.json()) as Problem
    expect(problem.code).toBe('VALIDATION_FAILED')
    expect(problem.errors?.map((error) => error.path)).toEqual([path])
    expect(
      await t.db
        .select()
        .from(authPasskeyChallenge)
        .where(eq(authPasskeyChallenge.userId, who.id))
    ).toEqual([])
  })

  it('is offered first, before the code, and asks for user verification', async () => {
    const { who, passkey } = await enrolled()
    const methods = await call(methodsRoute, who, { method: 'GET' })
    expect(await methods.json()).toEqual({ methods: ['passkey', 'totp'] })
    expect((await startStepUp(who)).options).toMatchObject({
      rpId: 'localhost',
      userVerification: 'required',
      allowCredentials: [
        {
          id: passkey.credentialId,
          type: 'public-key',
          transports: ['internal'],
        },
      ],
    })
  })

  it('works again and again with a synced passkey, whose counter stays zero', async () => {
    const { who, passkey } = await enrolled({ synced: true })
    for (let i = 0; i < 2; i += 1) {
      const response = await answer(who, await startStepUp(who), passkey, {
        counter: 0,
      })
      expect(response.status).toBe(200)
    }
    expect(await grantsOf(who.id)).toHaveLength(2)
  })

  it('burns the challenge on a failed try', async () => {
    const { who, passkey } = await enrolled()
    const start = await startStepUp(who)

    await expectRefused(
      await answer(who, start, passkey, { forged: true }),
      who.id
    )
    // Gone, although the request that failed was rolled back
    expect(await challengeRows(start.challengeId)).toEqual([])
    // So the right answer to it comes too late
    await expectRefused(await answer(who, start, passkey), who.id)
    // The refusals are on record
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actorId, who.id),
          eq(auditLog.action, 'auth.step_up.failed')
        )
      )
    expect(rows.map((row) => row.after)).toEqual([
      {
        scope: 'withdrawal:create',
        method: 'passkey',
        reason: 'invalid_proof',
      },
      {
        scope: 'withdrawal:create',
        method: 'passkey',
        reason: 'invalid_proof',
      },
    ])
  })

  it('gives one of several requests that race for a challenge the grant', async () => {
    const { who, passkey } = await enrolled({ synced: true })
    const start = await startStepUp(who)
    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        answer(who, start, passkey, { counter: 0 })
      )
    )
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 422, 422, 422, 422, 422,
    ])
    expect(await grantsOf(who.id)).toHaveLength(1)
  })

  it('refuses a challenge of another session, user or scope', async () => {
    const { who, passkey } = await enrolled()

    // The same person, signed in somewhere else
    const elsewhere = { cookie: await signIn(testAuth, who) }
    const start = await startStepUp(who)
    await expectRefused(await answer(elsewhere, start, passkey), who.id)

    // Someone else, with a passkey of their own
    const other = await enrolled()
    await expectRefused(
      await answer(other.who, start, other.passkey),
      other.who.id
    )

    // The same person, for something else
    await expectRefused(
      await answer(who, start, passkey, { scope: 'security:change' }),
      who.id
    )

    // None of them could spend it: it still works for what it is for
    expect((await answer(who, start, passkey)).status).toBe(200)
  })

  it('refuses the challenge of an enrolment, and a step-up challenge enrols nothing', async () => {
    const { who, passkey } = await enrolled()
    const enrol = await startEnrolment(who)
    await expectRefused(
      await answer(
        who,
        {
          challengeId: enrol.challengeId,
          options: { challenge: enrol.options.challenge, rpId: 'localhost' },
        },
        passkey
      ),
      who.id
    )

    const stepUp = await startStepUp(who)
    const added = await add(
      who,
      {
        challengeId: stepUp.challengeId,
        options: {
          challenge: stepUp.options.challenge,
          rp: { id: 'localhost' },
        },
      },
      softwarePasskey()
    )
    expect(added.status).toBe(422)
    expect(await codeOf(added)).toBe('PASSKEY_NOT_VERIFIED')
    expect(await passkeysOf(who.id)).toHaveLength(1)
  })

  it('refuses a challenge that has expired', async () => {
    const { who, passkey } = await enrolled()
    const start = await startStepUp(who)
    later(120)
    await expectRefused(await answer(who, start, passkey), who.id)
  })

  it('refuses an assertion without user verification', async () => {
    const { who, passkey } = await enrolled()
    await expectRefused(
      await answer(who, await startStepUp(who), passkey, {
        userVerified: false,
      }),
      who.id
    )
  })

  it('refuses another origin and another rpID', async () => {
    const { who, passkey } = await enrolled()
    for (const ceremony of [
      { origin: 'https://attacker.example.org' },
      // Another app on this machine, which shares the rpID
      { origin: 'http://localhost:4000' },
      { rpId: 'attacker.example.org' },
    ]) {
      await expectRefused(
        await answer(who, await startStepUp(who), passkey, ceremony),
        who.id
      )
    }
  })

  it('refuses a counter that went back', async () => {
    const { who, passkey } = await enrolled()
    expect(
      (await answer(who, await startStepUp(who), passkey, { counter: 40 }))
        .status
    ).toBe(200)
    for (const counter of [40, 39, 0]) {
      const response = await answer(who, await startStepUp(who), passkey, {
        counter,
      })
      expect(response.status, String(counter)).toBe(422)
    }
    expect(await grantsOf(who.id)).toHaveLength(1)
    expect((await passkeysOf(who.id))[0].counter).toBe(40)
  })

  it('gives one of two answers with the same counter the grant, when they race', async () => {
    // As a copy of a device's key and the device itself would
    const { who, passkey } = await enrolled()
    const starts = [await startStepUp(who), await startStepUp(who)]
    const responses = await Promise.all(
      starts.map((start) => answer(who, start, passkey, { counter: 7 }))
    )
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 422,
    ])
  })

  it("refuses another user's passkey", async () => {
    const { who } = await enrolled()
    const other = await enrolled()
    // The challenge is the caller's own, and the signature is good
    await expectRefused(
      await answer(who, await startStepUp(who), other.passkey),
      who.id
    )
    expect((await passkeysOf(other.who.id))[0].counter).toBe(1)
  })

  it('refuses a passkey that was removed after the challenge was made', async () => {
    const { who, passkey, passkeyId } = await enrolled()
    const start = await startStepUp(who)
    await t.db.delete(authPasskey).where(eq(authPasskey.id, passkeyId))
    await expectRefused(await answer(who, start, passkey), who.id)
  })

  it('has nothing to offer someone without a passkey', async () => {
    const who = await person()
    const response = await call(stepUpOptionsRoute, who, {
      body: { scope: 'withdrawal:create', request: FIVE },
    })
    expect(response.status).toBe(409)
    expect(await codeOf(response)).toBe('STEP_UP_NOT_ENROLLED')
  })
})

describe('adding a passkey', () => {
  it('enrols nothing without a code, or while step-up is off', async () => {
    const who = await person()

    const noCode = await call(enrolOptionsRoute, who)
    expect(noCode.status).toBe(403)
    expect(await noCode.json()).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'passkey:add',
    })

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    runtime('off')
    const off = await call(enrolOptionsRoute, who)
    expect(off.status).toBe(409)
    expect(await codeOf(off)).toBe('PASSKEY_ENROLMENT_OFF')
    vi.mocked(console.warn).mockRestore()
    runtime()

    // And a made-up challenge is no way round it
    const invented = await add(
      who,
      {
        challengeId: crypto.randomUUID(),
        options: { challenge: 'AAAA', rp: { id: 'localhost' } },
      },
      softwarePasskey()
    )
    expect(invented.status).toBe(422)
    expect(await passkeysOf(who.id)).toEqual([])
    expect(
      await t.db
        .select()
        .from(authPasskeyChallenge)
        .where(eq(authPasskeyChallenge.userId, who.id))
    ).toEqual([])
  })

  it('takes one code for one passkey', async () => {
    const who = await person()
    await startEnrolment(who)
    const second = await call(enrolOptionsRoute, who)
    expect(second.status).toBe(403)
  })

  it('needs an authenticator app, also from someone who verifies with a passkey', async () => {
    const { who, passkey } = await enrolled()
    // As after an authenticator was taken away by hand
    await t.db.delete(authTwoFactor).where(eq(authTwoFactor.userId, who.id))
    const verified = await answer(
      who,
      await startStepUp(who, { scope: 'passkey:add' }),
      passkey,
      { scope: 'passkey:add' }
    )
    expect(verified.status).toBe(200)

    const response = await call(enrolOptionsRoute, who)
    expect(response.status).toBe(409)
    expect(await codeOf(response)).toBe('STEP_UP_NOT_ENROLLED')
  })

  it('asks the browser for what the server will check, and names no one', async () => {
    const { who, passkey } = await enrolled()
    const { options } = await startEnrolment(who)
    expect(options).toMatchObject({
      rp: { id: 'localhost', name: siteConfig.brand },
      attestation: 'none',
      excludeCredentials: [{ id: passkey.credentialId }],
      authenticatorSelection: {
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
    })
    const { user } = options as unknown as { user: { id: string } }
    const handle = Buffer.from(user.id, 'base64url')
    expect(handle).toHaveLength(32)
    expect(handle.toString('latin1')).not.toContain(who.id)
  })

  it('writes the row, an audit row without the key, and a list the person can read', async () => {
    const { who, passkeyId } = await enrolled({ synced: true })
    const list = await call(listRoute, who, { method: 'GET' })
    const { passkeys } = (await list.json()) as { passkeys: unknown[] }
    expect(passkeys).toEqual([
      {
        id: passkeyId,
        name: 'Passkey',
        synced: true,
        createdAt: expect.stringMatching(/^\d{4}-/),
      },
    ])
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, passkeyId))
    expect(row).toMatchObject({
      action: 'auth.passkey.added',
      entityType: 'passkey',
      actorId: who.id,
      after: { passkeyName: 'Passkey', type: 'synced' },
    })
    // Only what the browser said that the server knows
    expect((await passkeysOf(who.id))[0].transports).toBe('internal')
  })

  it.each<[string, Ceremony]>([
    ['without user verification', { userVerified: false }],
    ['from another origin', { origin: 'https://attacker.example.org' }],
    ['for another rpID', { rpId: 'attacker.example.org' }],
  ])('refuses one made %s, and burns the challenge', async (_, ceremony) => {
    const who = await person()
    const start = await startEnrolment(who)
    const refused = await add(who, start, softwarePasskey(), ceremony)
    expect(refused.status).toBe(422)
    expect(await codeOf(refused)).toBe('PASSKEY_NOT_VERIFIED')
    expect(await challengeRows(start.challengeId)).toEqual([])
    expect((await add(who, start, softwarePasskey())).status).toBe(422)
    expect(await passkeysOf(who.id)).toEqual([])
  })

  it('refuses the challenge of another session, of another user and an old one', async () => {
    const who = await person()
    const start = await startEnrolment(who)
    const elsewhere = { cookie: await signIn(testAuth, who) }
    const other = await person()
    for (const caller of [elsewhere, other]) {
      expect((await add(caller, start, softwarePasskey())).status).toBe(422)
    }
    later(300)
    expect((await add(who, start, softwarePasskey())).status).toBe(422)
    expect(await passkeysOf(who.id)).toEqual([])
    expect(await passkeysOf(other.id)).toEqual([])
  })

  it('adds one passkey when several requests race for one challenge', async () => {
    const who = await person()
    const start = await startEnrolment(who)
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => add(who, start, softwarePasskey()))
    )
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 422, 422, 422, 422,
    ])
    expect(await passkeysOf(who.id)).toHaveLength(1)
  })

  it('refuses a passkey that is on an account already', async () => {
    const { passkey } = await enrolled()
    const who = await person()
    const response = await add(who, await startEnrolment(who), passkey)
    expect(response.status).toBe(409)
    expect(await codeOf(response)).toBe('PASSKEY_ALREADY_ADDED')
    expect(await passkeysOf(who.id)).toEqual([])
  })

  it.each([0, 1024, 3000])(
    'refuses a signed credential id of %i bytes, whatever id is named next to it',
    async (idLength) => {
      const who = await person()
      const passkey = softwarePasskey({ idLength })

      // Named with a short id, as the contract lets through
      const start = await startEnrolment(who)
      const made = passkey.create(start.options)
      const response = await call(addRoute, who, {
        body: {
          challengeId: start.challengeId,
          response: { ...made, id: 'AAAA', rawId: 'AAAA' },
        },
      })
      expect(response.status).toBe(422)

      // Named as it is, past the contract
      const again = await startEnrolment(who)
      const session = await testAuth.adapter.getSession(
        sessionHeaders(who.cookie)
      )
      expect(
        await testAuth.adapter.passkeys!.enrol(
          t.db,
          session!,
          {
            challengeId: again.challengeId,
            response: passkey.create(again.options),
          },
          { url: TEST_ORIGIN, now: clock }
        )
      ).toEqual({ ok: false, reason: 'not_verified' })
      expect(await passkeysOf(who.id)).toEqual([])
    }
  )

  it('takes the longest credential id WebAuthn allows', async () => {
    const who = await person()
    const passkey = softwarePasskey({ idLength: 1023 })
    const response = await add(who, await startEnrolment(who), passkey)
    expect(response.status).toBe(201)
    expect((await passkeysOf(who.id))[0].credentialID).toBe(
      passkey.credentialId
    )
  })

  it('refuses an answer that names another id than the device signed', async () => {
    const who = await person()
    const start = await startEnrolment(who)
    const made = softwarePasskey().create(start.options)
    made.id = made.rawId = softwarePasskey().credentialId
    const response = await call(addRoute, who, {
      body: { challengeId: start.challengeId, response: made },
    })
    expect(response.status).toBe(422)
    expect(await passkeysOf(who.id)).toEqual([])
  })

  it('calls no address a certificate names', async () => {
    // For some formats the verifier asks the revocation list a
    // certificate names. The app never asked for a certificate.
    const fetched = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Nothing may be fetched'))
    const who = await person()
    try {
      for (const format of ['apple', 'packed']) {
        const start = await startEnrolment(who)
        const made = softwarePasskey().create(start.options)
        const object = isoCBOR.decodeFirst<Map<string, unknown>>(
          new Uint8Array(
            Buffer.from(made.response.attestationObject, 'base64url')
          )
        )
        object.set('fmt', format)
        object.set('attStmt', new Map([['x5c', [certificate]]]))
        made.response.attestationObject = Buffer.from(
          isoCBOR.encode(object as Parameters<typeof isoCBOR.encode>[0])
        ).toString('base64url')
        const response = await call(addRoute, who, {
          body: { challengeId: start.challengeId, response: made },
        })
        expect(response.status, format).toBe(422)
      }
      expect(fetched).not.toHaveBeenCalled()
    } finally {
      fetched.mockRestore()
    }
  })

  it(`stops at ${MAX_PASSKEYS}, also when two requests race for the last place`, async () => {
    const { who } = await enrolled()
    const [row] = await passkeysOf(who.id)
    const more = (from: number, to: number) =>
      t.db.insert(authPasskey).values(
        Array.from({ length: to - from }, (_, i) => ({
          ...row,
          id: crypto.randomUUID(),
          credentialID: `${row.credentialID}-${from + i}`,
        }))
      )
    await more(1, MAX_PASSKEYS - 1)
    const starts = [await startEnrolment(who), await startEnrolment(who)]
    const responses = await Promise.all(
      starts.map((start) => add(who, start, softwarePasskey()))
    )
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ])
    expect(await passkeysOf(who.id)).toHaveLength(MAX_PASSKEYS)

    await verifyByCode(who, 'passkey:add')
    const full = await call(enrolOptionsRoute, who)
    expect(full.status).toBe(409)
    expect(await codeOf(full)).toBe('PASSKEY_LIMIT_REACHED')
  })
})

describe('naming and removing a passkey', () => {
  const rename = (who: Person, passkeyId: string, name: string) =>
    call(renameRoute, who, {
      method: 'PATCH',
      params: { passkeyId },
      body: { name },
    })
  const remove = (who: Person, passkeyId: string) =>
    call(removeRoute, who, { params: { passkeyId } })

  it('renames it, and records both names', async () => {
    const { who, passkeyId } = await enrolled()
    const response = await rename(who, passkeyId, '  Work laptop ')
    expect(await response.json()).toMatchObject({
      passkey: { id: passkeyId, name: 'Work laptop' },
    })
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, passkeyId),
          eq(auditLog.action, 'auth.passkey.renamed')
        )
      )
    expect(row).toMatchObject({
      before: { passkeyName: 'Passkey' },
      after: { passkeyName: 'Work laptop' },
    })
    for (const name of ['', '   ', 'x'.repeat(41)]) {
      expect((await rename(who, passkeyId, name)).status).toBe(422)
    }
  })

  it('removes it after a code, and it works for nothing from then on', async () => {
    const { who, passkey, passkeyId } = await enrolled()
    const asked = await remove(who, passkeyId)
    expect(asked.status).toBe(403)
    expect(await passkeysOf(who.id)).toHaveLength(1)

    await verifyByCode(who, 'security:change')
    expect((await remove(who, passkeyId)).status).toBe(200)

    expect(await passkeysOf(who.id)).toEqual([])
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, passkeyId),
          eq(auditLog.action, 'auth.passkey.removed')
        )
      )
    expect(row.before).toMatchObject({ passkeyName: 'Passkey' })
    expect((await signInWith(passkey)).status).toBe(401)
  })

  it("answers 404 for another user's passkey, and leaves it alone", async () => {
    const owner = await enrolled()
    const who = await person()
    await verifyByCode(who, 'security:change')
    for (const response of [
      await rename(who, owner.passkeyId, 'Mine now'),
      await remove(who, owner.passkeyId),
    ]) {
      expect(response.status).toBe(404)
    }
    const [row] = await passkeysOf(owner.who.id)
    expect(row.name).toBe('Passkey')
    const list = await call(listRoute, who, { method: 'GET' })
    expect(await list.json()).toEqual({ passkeys: [] })
  })
})

/** Signs in through the plugin's endpoints, as the sign-in page does. */
async function signInWith(
  passkey: SoftwarePasskey,
  ceremony?: Ceremony,
  auth: TestAuth = testAuth,
  sentTo?: string
) {
  const start = await callAuth(auth, '/passkey/generate-authenticate-options', {
    sentTo,
  })
  expect(start.status).toBe(200)
  const options = (await start.json()) as { challenge: string; rpId: string }
  return callAuth(auth, '/passkey/verify-authentication', {
    sentTo,
    cookie: cookiesOf(start),
    body: { response: passkey.get(options, ceremony) },
  })
}

describe('signing in with a passkey', () => {
  it('a passkey the app enrolled signs in through the plugin', async () => {
    const { who, passkey } = await enrolled()
    const before = await sessionsOf(who.id)

    const response = await signInWith(passkey)

    expect(response.status).toBe(200)
    // Signed in for good: no code is asked for on top
    expect(await response.json()).not.toHaveProperty('twoFactorRedirect')
    const session = await testAuth.adapter.getSession(
      sessionHeaders(cookiesOf(response))
    )
    expect(session?.user.id).toBe(who.id)
    expect(before.map((row) => row.id)).not.toContain(session?.id)
    // Counted by the plugin in the row the app wrote
    expect((await passkeysOf(who.id))[0].counter).toBe(2)
    // And the new session has verified for nothing yet
    const asked = await call(enrolOptionsRoute, { cookie: cookiesOf(response) })
    expect(asked.status).toBe(403)
  })

  it('tells nobody who has a passkey: the options name no one, and every refusal reads the same', async () => {
    const { passkey } = await enrolled()
    const start = await callAuth(
      testAuth,
      '/passkey/generate-authenticate-options'
    )
    const options = (await start.json()) as Record<string, unknown>
    expect(options).not.toHaveProperty('allowCredentials')
    expect(options.userVerification).toBe('required')

    const refusals = [
      await signInWith(softwarePasskey()),
      await signInWith(passkey, { forged: true }),
      await signInWith(passkey, { userVerified: false }),
      await signInWith(passkey, { origin: 'https://attacker.example.org' }),
      await signInWith(passkey, { rpId: 'attacker.example.org' }),
      await signInWith(passkey, { counter: 0 }),
    ]
    for (const response of refusals) {
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({
        code: PASSKEY_SIGN_IN_FAILED,
        message: 'That passkey did not work.',
      })
      expect(
        await testAuth.adapter.getSession(sessionHeaders(cookiesOf(response)))
      ).toBeNull()
    }
  })

  it('gives an id that is not base64url the same refusal, before it reaches the database', async () => {
    const start = await callAuth(
      testAuth,
      '/passkey/generate-authenticate-options'
    )
    const { passkey } = await enrolled()
    const answered = passkey.get(
      (await start.json()) as { challenge: string; rpId: string }
    )
    for (const response of [
      { ...answered, id: 'AAAA\u0000' },
      { ...answered, id: '' },
      { ...answered, id: 'A'.repeat(1365) },
      { ...answered, id: { not: 'text' } },
      {},
    ]) {
      const refused = await callAuth(
        testAuth,
        '/passkey/verify-authentication',
        { cookie: cookiesOf(start), body: { response } }
      )
      expect(refused.status).toBe(401)
      expect(await refused.json()).toEqual({
        code: PASSKEY_SIGN_IN_FAILED,
        message: 'That passkey did not work.',
      })
    }
  })

  it('takes a challenge once, also after a failed try', async () => {
    const { passkey } = await enrolled()
    const start = await callAuth(
      testAuth,
      '/passkey/generate-authenticate-options'
    )
    const options = (await start.json()) as { challenge: string; rpId: string }
    const send = (ceremony?: Ceremony) =>
      callAuth(testAuth, '/passkey/verify-authentication', {
        cookie: cookiesOf(start),
        body: { response: passkey.get(options, ceremony) },
      })
    expect((await send({ forged: true })).status).toBe(401)
    expect((await send()).status).toBe(401)
  })

  it('does not take the answer to a step-up, nor the other way round', async () => {
    const { who, passkey } = await enrolled()
    const stepUp = await startStepUp(who)
    const start = await callAuth(
      testAuth,
      '/passkey/generate-authenticate-options'
    )
    const signInOptions = (await start.json()) as {
      challenge: string
      rpId: string
    }
    const response = await callAuth(
      testAuth,
      '/passkey/verify-authentication',
      {
        cookie: cookiesOf(start),
        body: { response: passkey.get(stepUp.options) },
      }
    )
    expect(response.status).toBe(401)
    await expectRefused(
      await answer(who, { ...stepUp, options: signInOptions }, passkey),
      who.id
    )
  })

  it('works for someone whose authenticator is gone, and gives them no second factor', async () => {
    const { who, passkey } = await enrolled()
    await t.db.delete(authTwoFactor).where(eq(authTwoFactor.userId, who.id))
    await t.db
      .update(authUser)
      .set({ twoFactorEnabled: false })
      .where(eq(authUser.id, who.id))
    const response = await signInWith(passkey)
    expect(response.status).toBe(200)
    const cookie = cookiesOf(response)
    const session = await testAuth.adapter.getSession(sessionHeaders(cookie))
    expect(session?.user.twoFactorEnabled).toBe(false)
    const methods = await call(methodsRoute, { cookie }, { method: 'GET' })
    expect(await methods.json()).toEqual({ methods: ['passkey'] })
  })

  it('ends with the account: a deleted user takes their passkeys along', async () => {
    const { who, passkey } = await enrolled()
    await startStepUp(who)
    await t.db.delete(authUser).where(eq(authUser.id, who.id))
    expect(await passkeysOf(who.id)).toEqual([])
    expect((await signInWith(passkey)).status).toBe(401)
  })

  it('is not served in demo mode', async () => {
    const { passkey } = await enrolled()
    const start = await callAuth(
      testAuth,
      '/passkey/generate-authenticate-options'
    )
    const options = (await start.json()) as { challenge: string; rpId: string }
    demo.on = true
    expect(
      (await callAuth(testAuth, '/passkey/generate-authenticate-options'))
        .status
    ).toBe(404)
    const response = await callAuth(
      testAuth,
      '/passkey/verify-authentication',
      {
        cookie: cookiesOf(start),
        body: { response: passkey.get(options) },
      }
    )
    expect(response.status).toBe(404)
  })
})

describe('the site a passkey belongs to', () => {
  const otherPort = 'http://localhost:3111'

  it('is the host of the public address, whatever address a request was sent to', async () => {
    const deployed = testAuthOf({
      baseUrl: 'https://app.example.org',
      trustLocalOrigin: false,
    })
    const { who, passkey } = await enrolled({ synced: true })
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      immediateDb,
      auth: {
        ...deployed.adapter,
        // The session is the test's own: only the site differs
        getSession: (headers) => testAuth.adapter.getSession(headers),
      },
      stepUpEnforcement: 'on',
      now: () => clock,
    })
    const start = await startStepUp(who)
    expect(start.options.rpId).toBe('app.example.org')

    for (const origin of [
      TEST_ORIGIN,
      'https://example.org',
      'https://other.example.org',
      'http://app.example.org',
    ]) {
      const response = await answer(who, await startStepUp(who), passkey, {
        origin,
        counter: 0,
      })
      expect(response.status, origin).toBe(422)
    }
    const right = await answer(who, start, passkey, {
      origin: 'https://app.example.org',
      counter: 0,
    })
    expect(right.status).toBe(200)
  })

  it('takes the local address a request was sent to only when that is trusted', async () => {
    const { who, passkey } = await enrolled({ synced: true })
    const fromOtherPort = { origin: otherPort, sentTo: otherPort, counter: 0 }

    const untrusted = await answer(
      who,
      await startStepUp(who),
      passkey,
      fromOtherPort
    )
    expect(untrusted.status).toBe(422)

    testAuth = testAuthOf({ trustLocalOrigin: true })
    try {
      runtime()
      const trusted = await answer(
        who,
        await startStepUp(who),
        passkey,
        fromOtherPort
      )
      expect(trusted.status).toBe(200)
      // A page on another port than the one the request went to
      const neighbour = await answer(who, await startStepUp(who), passkey, {
        ...fromOtherPort,
        origin: 'http://localhost:4000',
      })
      expect(neighbour.status).toBe(422)
      expect(
        (await signInWith(passkey, fromOtherPort, testAuth, otherPort)).status
      ).toBe(200)
    } finally {
      testAuth = testAuthOf()
    }
  })
})

describe('a burst of proofs on a pool of five', () => {
  // Ten at once, each of which has to write while its request holds a
  // connection. If that write needed another one from the same pool,
  // five requests would hold all five and wait for a sixth, until the
  // connect timeout of five seconds.
  const BURST = 10
  const madeUp = () =>
    softwarePasskey().get({ challenge: 'AAAA', rpId: 'localhost' })

  const bursts: [string, (who: Person) => Promise<Response>, string][] = [
    [
      'passkey answers to a made-up challenge',
      (who) =>
        call(verifyRoute, who, {
          body: {
            scope: 'withdrawal:create',
            request: FIVE,
            method: 'passkey',
            challengeId: crypto.randomUUID(),
            response: madeUp(),
          },
        }),
      'STEP_UP_FAILED',
    ],
    [
      'wrong codes',
      (who) =>
        call(verifyRoute, who, {
          body: {
            scope: 'withdrawal:create',
            request: FIVE,
            method: 'totp',
            code: '000000',
          },
        }),
      'STEP_UP_FAILED',
    ],
    [
      'new passkeys for a made-up challenge',
      (who) =>
        add(
          who,
          {
            challengeId: crypto.randomUUID(),
            options: { challenge: 'AAAA', rp: { id: 'localhost' } },
          },
          softwarePasskey()
        ),
      'PASSKEY_NOT_VERIFIED',
    ],
  ]

  it.each(bursts)(
    '%s: all are answered, and nobody waits',
    async (_, send, code) => {
      const who = await person()
      const since = performance.now()
      const burst = Array.from({ length: BURST }, () => send(who))
      // Someone else's read, once the burst has taken its connections
      await new Promise((resolve) => setTimeout(resolve, 50))
      const readSince = performance.now()
      await t.db.execute(sql`select 1`)
      const readTook = performance.now() - readSince

      const responses = await Promise.all(burst)

      expect(responses.map((response) => response.status)).toEqual(
        Array.from({ length: BURST }, () => 422)
      )
      for (const response of responses)
        expect(await codeOf(response)).toBe(code)
      expect(readTook).toBeLessThan(2_000)
      expect(performance.now() - since).toBeLessThan(4_000)
    }
  )

  it('codes that are right but used: one passes, and the rest are refused at once', async () => {
    const who = await person()
    const code = await currentTotp(who.totpSecret, clock)
    const since = performance.now()
    const responses = await Promise.all(
      Array.from({ length: BURST }, () =>
        call(verifyRoute, who, {
          body: {
            scope: 'withdrawal:create',
            request: FIVE,
            method: 'totp',
            code,
          },
        })
      )
    )
    expect(responses.map((response) => response.status).sort()).toEqual([
      200,
      ...Array.from({ length: BURST - 1 }, () => 422),
    ])
    expect(performance.now() - since).toBeLessThan(4_000)
  })
})
