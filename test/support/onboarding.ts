import { eq } from 'drizzle-orm'
import { expect } from 'vitest'

import type { Role } from '~domain/authz/roles'
import type { OnboardingAnswersInput } from '~domain/onboarding/answers'
import type { SandboxCheckOutcome } from '~domain/onboarding/sandbox'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { customerOfUser, type Customer } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import { kycApplications } from '~server/db/schema'
import type { RouteContract } from '~server/http/contract'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import type { OnboardingView } from '~server/onboarding/view'
import { mockSettleSeconds } from '~server/providers/mock'
import { runBackgroundWork } from '~server/work/run'
import type { TestDb } from '~test/setup/test-db'

import { GET as getKybApplication } from '~app/api/ops/v1/kyb/applications/[applicationId]/route'
import { POST as decideKybApplication } from '~app/api/ops/v1/kyb/applications/[applicationId]/decision/route'
import { GET as listKybApplications } from '~app/api/ops/v1/kyb/applications/route'
import { GET as getKycApplication } from '~app/api/ops/v1/kyc/applications/[applicationId]/route'
import { POST as decideKycApplication } from '~app/api/ops/v1/kyc/applications/[applicationId]/decision/route'
import { GET as listKycReviewQueue } from '~app/api/ops/v1/kyc/applications/route'
import { POST as approveTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/approve/route'
import { POST as askTravelRuleAgain } from '~app/api/ops/v1/travel-rule/[transferId]/ask-again/route'
import { POST as rejectTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/reject/route'
import { GET as getTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/route'
import { GET as listTravelRule } from '~app/api/ops/v1/travel-rule/route'
import { PUT as saveBusinessDraft } from '~app/api/v1/business/draft/route'
import { GET as getBusiness } from '~app/api/v1/business/route'
import { POST as submitBusiness } from '~app/api/v1/business/submit/route'
import { POST as createDeposit } from '~app/api/v1/deposits/route'
import { POST as verifyStepUp } from '~app/api/v1/step-up/verify/route'
import { POST as createWithdrawal } from '~app/api/v1/withdrawals/route'
import { PUT as saveOnboardingDraft } from '~app/api/v1/onboarding/draft/route'
import { GET as getOnboarding } from '~app/api/v1/onboarding/route'
import { POST as chooseSandboxOutcome } from '~app/api/v1/onboarding/sandbox/[reference]/route'
import { POST as submitOnboarding } from '~app/api/v1/onboarding/submit/route'
import { GET as getCapabilities } from '~app/api/v1/me/capabilities/route'
import { createMemoryAuth, type MemoryAuth } from './memory-auth'

// The onboarding flow, driven the way the app drives it: through its
// routes, the real outbox and the real sweeper, on a clock the test
// moves. Shared by the tests of the customer's routes and of the ops
// routes.

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const handlers: Record<string, Handler> = {
  getOnboarding,
  saveOnboardingDraft,
  submitOnboarding,
  chooseSandboxOutcome,
  listKycReviewQueue,
  getKycApplication,
  decideKycApplication,
  getCapabilities,
  getBusiness,
  saveBusinessDraft,
  submitBusiness,
  listKybApplications,
  getKybApplication,
  decideKybApplication,
  listTravelRule,
  getTravelRule,
  approveTravelRule,
  rejectTravelRule,
  askTravelRuleAgain,
  createDeposit,
  createWithdrawal,
  verifyStepUp,
}

const ORIGIN = 'http://localhost:3000'

/** Answers a form would send. */
export const ANSWERS = {
  residenceCountry: 'PT',
  employmentStatus: 'employed',
  sourceOfFunds: 'salary',
  politicallyExposed: false,
} as const satisfies OnboardingAnswersInput

export interface Caller {
  userId: string
  headers: Headers
}

export interface CallOptions {
  params?: Record<string, string>
  /** The query string, as names and values. */
  query?: Record<string, string>
  body?: unknown
  /** The idempotency key. A new one per call unless given. */
  key?: string
}

export interface OnboardingHarness {
  memory: MemoryAuth
  /** The app's clock, as routes, handlers and sweepers read it. */
  now(): Date
  /** Moves the clock forward. */
  advance(seconds: number): void
  /** A signed-in user with these roles. */
  person(roles?: Role[]): Promise<Caller>
  /** A signed-in customer who is not verified, with their record. */
  customer(): Promise<Caller & { customer: Customer }>
  call(
    operationId: string,
    caller: Caller | null,
    options?: CallOptions
  ): Promise<Response>
  /** GET /api/v1/onboarding, which has to answer 200. */
  view(caller: Caller): Promise<OnboardingView>
  /** One run of background work: the outbox, then the sweepers. */
  work(): ReturnType<typeof runBackgroundWork>
  /**
   * Moves time on and runs background work until the customer's status
   * is `status`, or fails after a minute of the app's time.
   */
  until(
    caller: Caller,
    status: OnboardingView['status']
  ): Promise<OnboardingView>
  /** Sends the answers and lets the check open. Returns the view. */
  submit(caller: Caller, answers?: object): Promise<OnboardingView>
  /** Picks an outcome in the sandbox check of the open application. */
  pick(caller: Caller, outcome: SandboxCheckOutcome): Promise<Response>
  /** A customer whose application waits for a reviewer. */
  inReview(): Promise<{
    caller: Caller
    customer: Customer
    applicationId: string
    version: number
  }>
  /** Puts the route runtime back. Call it in afterAll. */
  close(): void
}

export const problemOf = async (response: Response) =>
  (await response.json()) as Problem

export function onboardingHarness(t: TestDb): OnboardingHarness {
  const memory = createMemoryAuth()
  let clock = new Date('2026-03-02T09:00:00.000Z')
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })

  const contractOf = (operationId: string): RouteContract => {
    const contract = contracts.find((c) => c.operationId === operationId)
    if (!contract) throw new Error(`No contract named ${operationId}`)
    return contract
  }

  const harness: OnboardingHarness = {
    memory,
    now: () => clock,
    advance(seconds) {
      clock = new Date(clock.getTime() + seconds * 1000)
    },

    async person(roles = []) {
      const user = memory.addUser()
      if (roles.length > 0) {
        await withTx(t.db, (tx) =>
          setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
        )
      }
      return { userId: user.id, headers: memory.signIn(user.id).headers }
    },

    async customer() {
      const caller = await harness.person(['customer'])
      const customer = await customerOfUser(t.db, caller.userId)
      if (!customer) throw new Error('The customer role opens a customer')
      return { ...caller, customer }
    },

    call(operationId, caller, options = {}) {
      const contract = contractOf(operationId)
      const path = contract.path.replace(
        /\{(\w+)\}/g,
        (_, name: string) => options.params?.[name] ?? ''
      )
      const search = options.query
        ? `?${new URLSearchParams(options.query).toString()}`
        : ''
      const headers = new Headers(caller?.headers)
      headers.set('origin', ORIGIN)
      if (options.body !== undefined) {
        headers.set('content-type', 'application/json')
      }
      if (contract.idempotent) {
        headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
      }
      return handlers[operationId](
        new Request(`${ORIGIN}${path}${search}`, {
          method: contract.method,
          headers,
          body:
            options.body === undefined
              ? undefined
              : JSON.stringify(options.body),
        }),
        { params: Promise.resolve(options.params ?? {}) }
      )
    },

    async view(caller) {
      const response = await harness.call('getOnboarding', caller)
      expect(response.status).toBe(200)
      return (await response.json()) as OnboardingView
    },

    work: () =>
      runBackgroundWork(t.db, {
        budgetMs: 10_000,
        workerId: `test:${crypto.randomUUID()}`,
        now: () => clock,
      }),

    async until(caller, status) {
      const step = 5
      const limit = Math.max(60, mockSettleSeconds() * 3)
      for (let waited = 0; waited <= limit; waited += step) {
        await harness.work()
        const view = await harness.view(caller)
        if (view.status === status) return view
        harness.advance(step)
      }
      const view = await harness.view(caller)
      throw new Error(
        `Expected ${status}, still ${view.status} (${view.application?.state})`
      )
    },

    async submit(caller, answers = ANSWERS) {
      const response = await harness.call('submitOnboarding', caller, {
        body: answers,
      })
      expect(response.status).toBe(200)
      // The handler opens the check
      await harness.work()
      return harness.view(caller)
    },

    async pick(caller, outcome) {
      const { application } = await harness.view(caller)
      const reference = application?.checkUrl?.split('/').at(-1)
      if (!reference) throw new Error('There is no check to finish')
      return harness.call('chooseSandboxOutcome', caller, {
        params: { reference },
        body: { outcome },
      })
    },

    async inReview() {
      const caller = await harness.customer()
      await harness.submit(caller)
      expect((await harness.pick(caller, 'refer')).status).toBe(200)
      const view = await harness.until(caller, 'with_reviewer')
      const applicationId = view.application!.id
      const [row] = await t.db
        .select({ version: kycApplications.version })
        .from(kycApplications)
        .where(eq(kycApplications.id, applicationId))
      return {
        caller,
        customer: caller.customer,
        applicationId,
        version: row.version,
      }
    },

    close: () => setRouteRuntime(undefined),
  }
  return harness
}
