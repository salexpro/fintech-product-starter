import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

import { PERMISSIONS } from '~domain/authz/permissions'
import { ROLES } from '~domain/authz/roles'
import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import { PERSONAS } from '~domain/demo/personas'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { pathParamNames, type RouteContract } from '~server/http/contract'
import { contracts } from '~server/http/contracts'
import { contractOf, type RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { createMemoryAuth } from '~test/support/memory-auth'

import {
  countsAsDemoWrite,
  DEMO_CHECKED_OPERATIONS,
  isClosedInDemo,
} from './limits'
import { DETAILS } from '~test/support/business'

// Every route of the app, run through defineRoute with demo mode on and
// off. The database is not there: everything a route asks of it before
// its handler is stubbed, and a handler that reaches it fails, which is
// far enough to see what the demo's limits did.

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

// Every caller may do everything, so no route stops at its permission
vi.mock('~server/authz/roles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/authz/roles')>()),
  accessOf: async () => ({ roles: [...ROLES], permissions: [...PERMISSIONS] }),
}))

// And nobody has just got back into their account, which closes the console
vi.mock('~server/recovery/hold', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/recovery/hold')>()),
  recoveryHoldOfUser: async () => null,
}))

/** Every bucket counted, and the budgets the test has spent. */
const buckets = vi.hoisted(() => ({
  keys: [] as string[],
  spent: new Set<'address' | 'session' | 'user'>(),
}))
vi.mock('~server/http/rate-limit', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~server/http/rate-limit')>()
  return {
    ...actual,
    hitRateLimit: async (_db: unknown, input: { key: string }) => {
      buckets.keys.push(input.key)
      const spent =
        (input.key.startsWith('demo:address:') &&
          buckets.spent.has('address')) ||
        (input.key.startsWith('demo:session:') &&
          buckets.spent.has('session')) ||
        (input.key.startsWith('demo:user:') && buckets.spent.has('user'))
      return {
        allowed: !spent,
        limit: 1,
        remaining: spent ? 0 : 1,
        retryAfterSeconds: 42,
      }
    },
  }
})

const apiDir = fileURLToPath(new URL('../../app/api', import.meta.url))
const CRON_SECRET = 'cron-secret-for-the-route-matrix'
const SENT_REQUEST_ID = 'caller-chose-this-id'

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return routeFiles(path)
    return /^route\.tsx?$/.test(entry.name) ? [path] : []
  })
}

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const routes: { contract: RouteContract; handler: Handler }[] = []

/** Bodies that go past each demo limit, and the field each one names. */
const OVER_THE_LIMIT: Record<string, { body: unknown; field: string }> = {
  createDeposit: {
    body: { amount: '5000.01', fundingSourceId: 'fs_main' },
    field: 'amount',
  },
  createWithdrawal: {
    body: { amount: '2000.01', fundingSourceId: 'fs_main' },
    field: 'amount',
  },
  placeOrder: {
    body: {
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '25.000001',
    },
    field: 'quantity',
  },
  createConversion: {
    body: { direction: 'mint', amount: '2000.01' },
    field: 'amount',
  },
  addDestination: {
    body: {
      label: 'Anything a visitor types',
      address: '0x600d000000000000000000000000000000000002',
      details: { heldBy: 'self_hosted', recipient: 'self' },
    },
    field: 'label',
  },
  createApiKey: {
    body: {
      name: 'Anything a visitor types',
      scopes: ['events:read'],
      expiresInDays: 30,
    },
    field: 'name',
  },
  createWebhookEndpoint: {
    body: {
      url: 'https://hooks.example.org/in',
      eventTypes: ['transfer.settled'],
    },
    field: 'url',
  },
  renamePasskey: {
    body: { name: 'Anything a visitor types' },
    field: 'name',
  },
}

/** The same requests at the limit exactly, which the demo lets through. */
const AT_THE_LIMIT: Record<string, unknown> = {
  createDeposit: { amount: '5000.00', fundingSourceId: 'fs_main' },
  createWithdrawal: {
    amount: '2000.000000',
    destinationId: '00000000-0000-7000-8000-000000000001',
  },
  placeOrder: { symbol: 'ACME', side: 'buy', type: 'market', quantity: '25' },
  createConversion: { direction: 'mint', amount: '2000.00' },
  addDestination: {
    label: 'My wallet',
    address: '0x600d000000000000000000000000000000000002',
    details: {
      heldBy: 'self_hosted',
      recipient: 'other',
      recipientName: 'Nadia Ferro',
    },
  },
  createApiKey: {
    name: 'Data pipeline',
    scopes: ['events:read'],
    expiresInDays: 30,
  },
  createWebhookEndpoint: {
    url: 'https://webhook-sink.example.org/demo',
    eventTypes: ['transfer.settled'],
  },
  renamePasskey: { name: 'My laptop' },
}

const memory = createMemoryAuth()
const user = memory.addUser()
const { headers: sessionHeaders, session } = memory.signIn(user.id)

/** A request the route's own checks let as far as the demo's. */
interface CallOptions {
  /** Values for the path, in place of a made-up id. */
  params?: Record<string, string>
  /** Another caller's Authorization header. */
  authorization?: string
}

function requestFor(
  contract: RouteContract,
  body?: unknown,
  options: CallOptions = {}
) {
  const path = contract.path.replace(
    /\{([^}]+)\}/g,
    '00000000-0000-7000-8000-000000000001'
  )
  const headers = new Headers({ 'x-request-id': SENT_REQUEST_ID })
  if (contract.auth === 'session') {
    headers.set(
      'authorization',
      options.authorization ?? sessionHeaders.get('authorization')!
    )
  }
  if (contract.auth === 'cron') {
    headers.set('authorization', `Bearer ${CRON_SECRET}`)
  }
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
  }
  headers.set('x-forwarded-for', '203.0.113.7')
  const hasBody = contract.request.body !== undefined
  if (hasBody) headers.set('content-type', 'application/json')
  const params = Object.fromEntries(
    pathParamNames(contract.path).map((name) => [
      name,
      options.params?.[name] ?? '00000000-0000-7000-8000-000000000001',
    ])
  )
  return {
    request: new Request(`http://localhost:3000${path}`, {
      method: contract.method,
      headers,
      body: hasBody
        ? JSON.stringify(
            body ?? OVER_THE_LIMIT[contract.operationId]?.body ?? {}
          )
        : undefined,
    }),
    context: { params: Promise.resolve(params) },
  }
}

async function call(
  contract: RouteContract,
  body?: unknown,
  options?: CallOptions
) {
  const route = routes.find((entry) => entry.contract === contract)!
  const { request, context } = requestFor(contract, body, options)
  const response = await route.handler(request, context)
  const text = await response.text()
  let problem: Problem | null = null
  try {
    problem = JSON.parse(text) as Problem
  } catch {
    // Not JSON: not a problem document either
  }
  return { response, code: problem?.code ?? null, problem }
}

const isWrite = ({ method, auth, readsOnly }: RouteContract) =>
  method !== 'GET' && auth !== 'cron' && !readsOnly
const demoKeys = () => buckets.keys.filter((key) => key.startsWith('demo:'))
const DEMO_CODES: readonly string[] = Object.values(DEMO_LIMIT_CODES)

beforeAll(async () => {
  for (const file of routeFiles(apiDir)) {
    const loaded = (await import(file)) as Record<string, unknown>
    for (const handler of Object.values(loaded)) {
      const contract = contractOf(handler)
      if (contract) routes.push({ contract, handler: handler as Handler })
    }
  }
  // A handler that gets to the database fails on purpose. That is
  // logged as a bug, which is not what this test is about.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterAll(() => vi.restoreAllMocks())

beforeEach(() => {
  demo.on = false
  buckets.keys = []
  buckets.spent.clear()
  setRouteRuntime({
    databaseConfigured: true,
    db: new Proxy(
      {},
      {
        get() {
          throw new Error('There is no database in this test')
        },
      }
    ) as never,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    cronSecret: CRON_SECRET,
    now: () => new Date('2026-06-01T10:00:00Z'),
  })
})

afterEach(() => setRouteRuntime(undefined))

describe('the route matrix', () => {
  it('is every contract of the app, with writes among them', () => {
    expect(new Set(routes.map((route) => route.contract))).toEqual(
      new Set(contracts)
    )
    expect(contracts.filter(isWrite).length).toBeGreaterThan(10)
  })

  it('counts a search as a read, though it is a POST', () => {
    const reads = contracts.filter(({ readsOnly }) => readsOnly)
    expect(reads.map(({ operationId }) => operationId)).toEqual([
      'searchOpsCustomers',
    ])
    expect(reads.some(countsAsDemoWrite)).toBe(false)
  })

  it('names only operations that exist and write, in the demo checks', () => {
    for (const operationId of Object.keys(DEMO_CHECKED_OPERATIONS)) {
      const contract = contracts.find(
        (entry) => entry.operationId === operationId
      )
      expect(contract, operationId).toBeDefined()
      expect(isWrite(contract!), operationId).toBe(true)
      expect(OVER_THE_LIMIT[operationId], operationId).toBeDefined()
    }
  })
})

describe('with demo mode off', () => {
  it.each(contracts.map((contract) => [contract.operationId, contract]))(
    '%s: no demo limit is counted or answers, and the caller keeps its request id',
    async (_name, contract) => {
      // The budgets are spent and the body goes past every cap: none of
      // it matters with demo mode off
      buckets.spent.add('address')
      buckets.spent.add('session')
      buckets.spent.add('user')
      const { response, code } = await call(contract)
      expect(DEMO_CODES).not.toContain(code)
      expect(demoKeys()).toEqual([])
      expect(response.headers.get('x-request-id')).toBe(SENT_REQUEST_ID)
      // The route's own limit counts the person, as it always has. The
      // demo's own routes are not there at all outside demo mode: they
      // answer 404 before anything is counted (demoOnly)
      if (
        contract.rateLimit &&
        contract.auth === 'session' &&
        !contract.path.startsWith('/api/demo/')
      ) {
        expect(buckets.keys).toEqual([
          `${contract.operationId}:user:${user.id}`,
        ])
      }
    }
  )
})

describe('with demo mode on', () => {
  beforeEach(() => {
    demo.on = true
  })

  it.each(contracts.map((contract) => [contract.operationId, contract]))(
    '%s: a write spends the budgets and a read never does',
    async (_name, contract) => {
      buckets.spent.add('address')
      const { response, code, problem } = await call(contract)
      if (isClosedInDemo(contract)) {
        // Nobody signs in to the demo, so nobody has to get back in
        expect(response.status).toBe(404)
        expect(buckets.keys).toEqual([])
      } else if (isWrite(contract)) {
        expect(response.status).toBe(429)
        expect(code).toBe(DEMO_LIMIT_CODES.address_rate_limited)
        expect(response.headers.get('retry-after')).toBe('42')
        expect(problem?.detail).toMatch(/^This network has made/)
      } else {
        expect(DEMO_CODES).not.toContain(code)
        expect(demoKeys()).toEqual([])
      }
      // The demo never keeps an id the caller chose
      expect(response.headers.get('x-request-id')).not.toBe(SENT_REQUEST_ID)
    }
  )

  it.each(
    contracts
      .filter((contract) => isWrite(contract) && contract.auth === 'session')
      .map((contract) => [contract.operationId, contract])
  )(
    '%s: counts the session and the person as well as the address, and its own limit by session',
    async (_name, contract) => {
      buckets.spent.add('session')
      let answer = await call(contract)
      expect(answer.response.status).toBe(429)
      expect(answer.code).toBe(DEMO_LIMIT_CODES.session_rate_limited)
      expect(buckets.keys).toEqual([
        `${contract.operationId}:session:${session.id}`,
        'demo:address:203.0.113.7',
        'demo:address-day:203.0.113.7',
        `demo:session:${session.id}`,
      ])

      buckets.keys = []
      buckets.spent.clear()
      buckets.spent.add('user')
      answer = await call(contract)
      expect(answer.code).toBe(DEMO_LIMIT_CODES.user_rate_limited)
      expect(demoKeys()).toEqual([
        'demo:address:203.0.113.7',
        'demo:address-day:203.0.113.7',
        `demo:session:${session.id}`,
        `demo:user:${user.id}`,
      ])
    }
  )

  it.each(Object.entries(DEMO_CHECKED_OPERATIONS))(
    '%s: refuses a body past the cap with %s, under the field',
    async (operationId, expectedCode) => {
      const contract = contracts.find(
        (entry) => entry.operationId === operationId
      )!
      const { response, code, problem } = await call(contract)
      expect(response.status).toBe(422)
      expect(code).toBe(expectedCode)
      expect(problem?.errors).toEqual([
        {
          path: OVER_THE_LIMIT[operationId].field,
          message: problem?.detail,
        },
      ])
      expect(problem?.detail).toMatch(/^In the demo, /)
    }
  )

  it('refuses an ACUSD withdrawal to an address one unit past its cap', async () => {
    const contract = contracts.find(
      (entry) => entry.operationId === 'createWithdrawal'
    )!
    const { response, code, problem } = await call(contract, {
      amount: '2000.000001',
      destinationId: '00000000-0000-7000-8000-000000000001',
    })
    expect(response.status).toBe(422)
    expect(code).toBe(DEMO_LIMIT_CODES.withdrawal_too_large)
    expect(problem?.detail).toBe(
      'In the demo, a withdrawal is at most 2,000.00 ACUSD.'
    )
    expect(problem?.errors).toEqual([
      { path: 'amount', message: problem?.detail },
    ])
  })

  it.each(Object.keys(DEMO_CHECKED_OPERATIONS))(
    '%s: lets a body at the cap through to the route',
    async (operationId) => {
      const contract = contracts.find(
        (entry) => entry.operationId === operationId
      )!
      const { code } = await call(contract, AT_THE_LIMIT[operationId])
      expect(DEMO_CODES).not.toContain(code)
    }
  )
})

describe('what makes a demo person', () => {
  const riley = PERSONAS.find((persona) => persona.key === 'riley')!
  const jordan = PERSONAS.find((persona) => persona.key === 'jordan')!
  memory.addUser({ id: jordan.id })
  // Read as a passkey by the contract, and by nothing after it
  const passkey = {
    id: 'AAAA',
    rawId: 'AAAA',
    type: 'public-key',
    response: { clientDataJSON: 'AAAA', attestationObject: 'AAAA' },
  }
  const asJordan = memory.signIn(jordan.id).headers.get('authorization')!
  const byId = (operationId: string) =>
    contracts.find((contract) => contract.operationId === operationId)!

  it.each([
    ['on', true],
    ['off', false],
  ])(
    "with demo mode %s, changing a persona's roles is refused only in the demo",
    async (_name, on) => {
      demo.on = on
      const { response, code, problem } = await call(
        byId('assignRoles'),
        { roles: ['customer'] },
        { params: { userId: riley.id } }
      )
      if (on) {
        expect(response.status).toBe(403)
        expect(code).toBe(DEMO_LIMIT_CODES.person_fixed)
        expect(problem?.detail).toMatch(/shared by every visitor/)
      } else {
        expect(DEMO_CODES).not.toContain(code)
      }
    }
  )

  it('lets the roles of someone who is not a persona be changed in the demo', async () => {
    demo.on = true
    const { code } = await call(
      byId('assignRoles'),
      { roles: ['customer'] },
      { params: { userId: 'visitor_4821' } }
    )
    expect(DEMO_CODES).not.toContain(code)
  })

  it.each([
    ['on', true],
    ['off', false],
  ])(
    'with demo mode %s, a persona signing out the other sessions is refused only in the demo',
    async (_name, on) => {
      demo.on = on
      const { response, code } = await call(
        byId('revokeOtherSessions'),
        undefined,
        { authorization: asJordan }
      )
      if (on) {
        expect(response.status).toBe(403)
        expect(code).toBe(DEMO_LIMIT_CODES.person_fixed)
      } else {
        expect(DEMO_CODES).not.toContain(code)
      }
    }
  )

  it.each([
    'saveOnboardingDraft',
    'submitOnboarding',
    'chooseSandboxOutcome',
    'saveBusinessDraft',
    'submitBusiness',
  ])(
    '%s: a persona cannot start their checks over in the demo, a visitor can',
    async (operationId) => {
      demo.on = true
      const body =
        operationId === 'chooseSandboxOutcome'
          ? { outcome: 'approve' }
          : operationId.includes('Business')
            ? DETAILS
            : {
                residenceCountry: 'PT',
                employmentStatus: 'employed',
                sourceOfFunds: 'salary',
                politicallyExposed: false,
              }
      const asPersona = await call(byId(operationId), body, {
        authorization: asJordan,
        params: { reference: 'chk_123' },
      })
      expect(asPersona.response.status).toBe(403)
      expect(asPersona.code).toBe(DEMO_LIMIT_CODES.person_fixed)
      expect(asPersona.problem?.detail).toMatch(/start as a new customer/)

      const asVisitor = await call(byId(operationId), body, {
        params: { reference: 'chk_123' },
      })
      expect(DEMO_CODES).not.toContain(asVisitor.code)

      demo.on = false
      const off = await call(byId(operationId), body, {
        authorization: asJordan,
        params: { reference: 'chk_123' },
      })
      expect(DEMO_CODES).not.toContain(off.code)
    }
  )

  it.each([
    ['startPasskeyEnrolment', undefined],
    ['addPasskey', { challengeId: crypto.randomUUID(), response: passkey }],
    ['renamePasskey', { name: 'My laptop' }],
    ['removePasskey', undefined],
  ])(
    '%s: a persona has no passkeys in the demo, a visitor can',
    async (operationId, body) => {
      demo.on = true
      const asPersona = await call(byId(operationId), body, {
        authorization: asJordan,
      })
      expect(asPersona.response.status).toBe(403)
      expect(asPersona.code).toBe(DEMO_LIMIT_CODES.person_fixed)
      expect(asPersona.problem?.detail).toMatch(/start as a new customer/)

      const asVisitor = await call(byId(operationId), body)
      expect(DEMO_CODES).not.toContain(asVisitor.code)

      demo.on = false
      const off = await call(byId(operationId), body, {
        authorization: asJordan,
      })
      expect(DEMO_CODES).not.toContain(off.code)
    }
  )

  it('lets a visitor who is not a persona sign out their other sessions', async () => {
    demo.on = true
    const { code } = await call(byId('revokeOtherSessions'))
    expect(DEMO_CODES).not.toContain(code)
  })
})
