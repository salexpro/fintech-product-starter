import 'server-only'

import type { z } from 'zod'

import { DEMO_JOURNEY_CODES } from '~domain/demo/journeys'
import {
  checkDemoApiKeyName,
  checkDemoConversion,
  checkDemoDeposit,
  checkDemoDestination,
  checkDemoOrder,
  checkDemoPasskeyName,
  checkDemoWebhookUrl,
  checkDemoWithdrawal,
  DEMO_BUDGET_COPY,
  DEMO_DAILY_WRITE_BUDGET,
  DEMO_LIMIT_CODES,
  DEMO_WRITE_BUDGET,
  type DemoCheck,
  type DemoLimitCode,
} from '~domain/demo/limits'
import { getAsset } from '~domain/money/assets'
import { MoneyError, parseDecimal } from '~domain/money/decimal'
import type { Executor } from '~server/db/client'
import type { RouteContract, RouteProblem } from '~server/http/contract'
import type { createConversionContract } from '~server/http/contracts/conversions'
import type {
  createApiKeyContract,
  createWebhookEndpointContract,
} from '~server/http/contracts/ops-integrations'
import type { placeOrderContract } from '~server/http/contracts/orders'
import type { renamePasskeyContract } from '~server/http/contracts/passkeys'
import type {
  addDestinationContract,
  createDepositContract,
  createWithdrawalContract,
} from '~server/http/contracts/transfers'
import { ApiProblem } from '~server/http/problem'
import { clientAddressKey, hitRateLimit } from '~server/http/rate-limit'

/**
 * The demo's limits, as defineRoute applies them. Nothing here asks
 * whether demo mode is on: defineRoute asks demoMode() once per request
 * and calls these only when it is. With demo mode off none of this
 * runs, and src/server/demo/limits.routes.test.ts proves it over every
 * route.
 */

type BodyOf<Contract extends { request: { body?: z.ZodType } }> = z.output<
  NonNullable<Contract['request']['body']>
>

/** An amount as the API sends it, in minor units. Null when it is not one. */
function unitsOf(text: string, asset: 'USD' | 'ACUSD'): bigint | null {
  try {
    return parseDecimal(text, getAsset(asset).scale)
  } catch (error) {
    if (error instanceof MoneyError) return null
    throw error
  }
}

const OK: DemoCheck = { ok: true }

/**
 * What the demo checks in the body of a write, by operation. The body
 * has passed the route's contract already. An amount the route would
 * refuse anyway, such as one with too many decimals, is left to the
 * route, which says what is wrong with it.
 */
const BODY_CHECKS = {
  createDeposit: (body: BodyOf<typeof createDepositContract>) => {
    const amount = unitsOf(body.amount, 'USD')
    return amount === null ? OK : checkDemoDeposit(amount)
  },
  createWithdrawal: (body: BodyOf<typeof createWithdrawalContract>) => {
    // Dollars to a bank account, or ACUSD to an address
    const asset = 'destinationId' in body ? 'ACUSD' : 'USD'
    const amount = unitsOf(body.amount, asset)
    return amount === null ? OK : checkDemoWithdrawal(asset, amount)
  },
  placeOrder: (body: BodyOf<typeof placeOrderContract>) =>
    checkDemoOrder(body.quantity),
  createConversion: (body: BodyOf<typeof createConversionContract>) =>
    checkDemoConversion(body.amount),
  addDestination: (body: BodyOf<typeof addDestinationContract>) =>
    checkDemoDestination({
      label: body.label,
      recipientName:
        body.details.recipient === 'other' ? body.details.recipientName : null,
    }),
  createApiKey: (body: BodyOf<typeof createApiKeyContract>) =>
    checkDemoApiKeyName(body.name),
  createWebhookEndpoint: (body: BodyOf<typeof createWebhookEndpointContract>) =>
    checkDemoWebhookUrl(body.url),
  renamePasskey: (body: BodyOf<typeof renamePasskeyContract>) =>
    checkDemoPasskeyName(body.name),
} as const

export type DemoCheckedOperation = keyof typeof BODY_CHECKS

/** The operations whose body the demo checks, and the code each refuses with. */
export const DEMO_CHECKED_OPERATIONS: Readonly<
  Record<DemoCheckedOperation, DemoLimitCode>
> = {
  createDeposit: DEMO_LIMIT_CODES.deposit_too_large,
  createWithdrawal: DEMO_LIMIT_CODES.withdrawal_too_large,
  placeOrder: DEMO_LIMIT_CODES.order_too_large,
  createConversion: DEMO_LIMIT_CODES.conversion_too_large,
  addDestination: DEMO_LIMIT_CODES.label_not_offered,
  createApiKey: DEMO_LIMIT_CODES.label_not_offered,
  createWebhookEndpoint: DEMO_LIMIT_CODES.webhook_url_fixed,
  renamePasskey: DEMO_LIMIT_CODES.label_not_offered,
}

const isChecked = (operationId: string): operationId is DemoCheckedOperation =>
  Object.hasOwn(BODY_CHECKS, operationId)

/**
 * The refusal for a write whose body goes past a demo limit, or null.
 * A 422 that names the field, so a form shows it under the field, with
 * the limit's own code.
 */
export function demoBodyRefusal(
  operationId: string,
  body: unknown
): ApiProblem | null {
  if (!isChecked(operationId)) return null
  const check = (BODY_CHECKS[operationId] as (body: unknown) => DemoCheck)(body)
  if (check.ok) return null
  return new ApiProblem({
    status: 422,
    code: check.code,
    detail: check.message,
    errors: [{ path: check.field, message: check.message }],
  })
}

/**
 * The writes that src/server/demo/persona-guard.ts can refuse because
 * they would change a demo person. Named here, and not imported from
 * there, so the API reference does not load the database code.
 */
export const DEMO_PERSON_GUARDED = [
  'assignRoles',
  'revokeOtherSessions',
  'removeDestination',
  'saveOnboardingDraft',
  'submitOnboarding',
  'chooseSandboxOutcome',
  'startPasskeyEnrolment',
  'addPasskey',
  'renamePasskey',
  'removePasskey',
  'renewBackupCodes',
  'startOtherAuthenticator',
  'confirmAuthenticator',
  'saveBusinessDraft',
  'submitBusiness',
  // Asked by the gate of a customer (src/server/customers/ops-freeze.ts)
  'freezeCustomer',
  'unfreezeCustomer',
  // The same (src/server/recovery/ops-second-factor.ts)
  'removeSecondFactor',
] as const

/**
 * The ops actions whose gate asks, in demo mode, that the caller's
 * browser holds the journey the record was made in (needsSameTour in
 * src/domain/ops/gate.ts), and so can answer 403 DEMO_OTHER_TOUR. The
 * requeue of a dead event asks it of the event's record. A test reads
 * the same set from the code and fails when this list differs
 * (journey-gated.test.ts).
 */
export const DEMO_JOURNEY_GATED = [
  'releaseHold',
  'rejectHold',
  'approveTravelRule',
  'rejectTravelRule',
  'askTravelRuleAgain',
  'approveApproval',
  'declineApproval',
  'decideKycApplication',
  'decideKybApplication',
  'freezeCustomer',
  'unfreezeCustomer',
  'removeSecondFactor',
  'resolveTransfer',
  'cancelOrderAtBroker',
  'pollConversionAgain',
  'resolveReconBreak',
  'requeueOutboxEvent',
  'rotateApiKey',
  'revokeApiKey',
  'rotateWebhookSecret',
  'setWebhookEndpointStatus',
  'sendWebhookAgain',
] as const

/** Whether a route changes something, as the write budget counts it. */
export function countsAsDemoWrite(
  contract: Pick<RouteContract, 'method' | 'auth' | 'path' | 'readsOnly'>
): boolean {
  // A scheduler is not a visitor: the tick and the reset are never held back
  return (
    contract.method !== 'GET' &&
    !contract.readsOnly &&
    contract.auth !== 'cron' &&
    !isClosedInDemo(contract)
  )
}

/**
 * The ways back in for somebody who is not signed in. In demo mode they are
 * not there (src/server/recovery/route.ts), as the sign-in form is not.
 */
export const isClosedInDemo = ({ path }: Pick<RouteContract, 'path'>) =>
  path.startsWith('/api/v1/recovery/')

/**
 * Counts one write against the demo's budgets: the caller's address,
 * the visitor's session and the person signed in, if any. Refuses with
 * 429 and the seconds until the window ends once one is spent. The
 * route's own limit has been counted already, and is not given back.
 *
 * The address is the one the platform's proxy reports
 * (clientAddressKey). A request whose address cannot be read counts
 * against one bucket that all such requests share.
 */
export async function spendDemoWriteBudget(
  db: Executor,
  input: {
    headers: Headers
    session: { id: string; user: { id: string } } | null
    now: Date
  }
): Promise<void> {
  const spend = async (
    key: string,
    rule: { limit: number; windowSeconds: number },
    code: DemoLimitCode,
    detail: string
  ) => {
    const result = await hitRateLimit(db, { key, rule, now: input.now })
    if (!result.allowed) {
      throw new ApiProblem({
        status: 429,
        code,
        detail,
        retryAfterSeconds: result.retryAfterSeconds,
      })
    }
  }
  const address = clientAddressKey(input.headers)
  await spend(
    `demo:address:${address}`,
    DEMO_WRITE_BUDGET.perAddress,
    DEMO_LIMIT_CODES.address_rate_limited,
    DEMO_BUDGET_COPY.address
  )
  await spend(
    `demo:address-day:${address}`,
    DEMO_DAILY_WRITE_BUDGET.perAddress,
    DEMO_LIMIT_CODES.address_daily_limited,
    DEMO_BUDGET_COPY.addressDay
  )
  if (input.session === null) return
  await spend(
    `demo:session:${input.session.id}`,
    DEMO_WRITE_BUDGET.perSession,
    DEMO_LIMIT_CODES.session_rate_limited,
    DEMO_BUDGET_COPY.session
  )
  await spend(
    `demo:user:${input.session.user.id}`,
    DEMO_WRITE_BUDGET.perPerson,
    DEMO_LIMIT_CODES.user_rate_limited,
    DEMO_BUDGET_COPY.user
  )
}

/**
 * The answers the demo's limits add to a route, for the API reference.
 * Each says that it happens in demo mode only.
 */
export function demoProblemsOf(
  contract: Pick<RouteContract, 'method' | 'auth' | 'operationId' | 'path'>
): RouteProblem[] {
  if (!countsAsDemoWrite(contract)) return []
  const problems: RouteProblem[] = [
    {
      status: 429,
      code: DEMO_LIMIT_CODES.address_rate_limited,
      description:
        'Demo mode only: this address has used the write budget of its window. `Retry-After` says when to try again.',
    },
    {
      status: 429,
      code: DEMO_LIMIT_CODES.address_daily_limited,
      description:
        'Demo mode only: this address has used the write budget of its UTC day. `Retry-After` says when the day ends.',
    },
  ]
  if (contract.auth === 'session') {
    problems.push(
      {
        status: 429,
        code: DEMO_LIMIT_CODES.session_rate_limited,
        description:
          'Demo mode only: this session has used the write budget of its window. `Retry-After` says when to try again.',
      },
      {
        status: 429,
        code: DEMO_LIMIT_CODES.user_rate_limited,
        description:
          'Demo mode only: everyone signed in as this person together has used the write budget of its window. `Retry-After` says when to try again.',
      }
    )
  }
  if (
    (DEMO_PERSON_GUARDED as readonly string[]).includes(contract.operationId)
  ) {
    problems.push({
      status: 403,
      code: DEMO_LIMIT_CODES.person_fixed,
      description:
        'Demo mode only: the change would alter one of the demo people, whom every visitor shares.',
    })
  }
  if (
    (DEMO_JOURNEY_GATED as readonly string[]).includes(contract.operationId)
  ) {
    problems.push({
      status: 403,
      code: DEMO_JOURNEY_CODES.other_tour,
      description:
        "Demo mode only: the record was made in another visitor's tour. It can be worked only from the browser that made it.",
    })
  }
  if (contract.operationId === 'setOutboxSwitch') {
    problems.push(
      {
        status: 409,
        code: DEMO_LIMIT_CODES.switch_already_on,
        description:
          'Demo mode only: the switch is on already, and cannot be turned on again while it is.',
      },
      {
        status: 429,
        code: DEMO_LIMIT_CODES.switch_once_an_hour,
        description:
          'Demo mode only: anyone turned a switch on less than an hour ago. `Retry-After` says when one can be again.',
      }
    )
  }
  if (isChecked(contract.operationId)) {
    problems.push({
      status: 422,
      code: DEMO_CHECKED_OPERATIONS[contract.operationId],
      description:
        'Demo mode only: a field goes past what the demo allows. `errors` says which.',
    })
  }
  return problems
}
