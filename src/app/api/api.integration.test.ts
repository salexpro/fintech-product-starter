import { and, desc, eq } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { can, PERMISSIONS } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import type { Journal } from '~domain/ledger/journal'
import {
  buyFilled,
  buyLocked,
  depositInitiated,
  depositSettled,
  mintConfirmed,
  mintLocked,
  mintReserved,
  mintSubmitted,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { handlerPausedSwitch } from '~domain/outbox/events'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { EnvError } from '~lib/env'
import { siteConfig } from '~lib/site'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'
import { coversOneRequest, type StepUpScope } from '~domain/step-up/policy'
import type { ApiKeyScope } from '~domain/integrations/api-keys'
import type { ApprovedRequest } from '~server/auth/step-up-target'
import { lockRoleChanges, rolesOf, setRoles } from '~server/authz/roles'
import { customerOfUser, type Customer } from '~server/customers'
import { fileApproval } from '~server/approvals/store'
import { withTx } from '~server/db/client'
import {
  apiKeys,
  auditLog,
  authPasskey,
  authSession,
  customers,
  outboxEvents,
  stepUpGrants,
  userRoles,
  webhookEndpoints,
} from '~server/db/schema'
import type { RouteContract } from '~server/http/contract'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { hashApiKeySecret, newApiKey } from '~server/integrations/api-keys'
import { sealSecret } from '~server/integrations/secret-box'
import { newWebhookSecret } from '~server/integrations/signature'
import { append } from '~server/outbox/append'
import { outboxHandlers } from '~server/outbox/handlers'
import {
  createTestAuth,
  createTestUser,
  currentTotp,
  signIn,
  TEST_ORIGIN,
  type TestAuth,
  sessionOf,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { onPostgres, postJournals as post } from '~test/setup/test-ledger'
import { openTestBreak } from '~test/setup/test-break'
import { openTestHold } from '~test/setup/test-hold'
import { anyRequest, giveGrant } from '~test/setup/test-step-up'
import { parkedTestDeposit, reviewedTestSend } from '~test/setup/test-transfer'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { DETAILS } from '~test/support/business'

// Whether a route starts background work. The real kick does nothing
// outside a request, so a call is what is seen.
const kick = vi.hoisted(() => ({ calls: 0 }))
vi.mock('~server/work/kick', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~server/work/kick')>()),
  kickBackgroundWork: () => {
    kick.calls += 1
    return false
  },
}))

import { GET as getHealth } from './health/route'
import { GET as getOpenApi } from './openapi.json/route'
import { POST as pollConversionAgain } from './ops/v1/conversions/[conversionId]/poll-again/route'
import { GET as getOpsConversion } from './ops/v1/conversions/[conversionId]/route'
import { POST as freezeCustomer } from './ops/v1/customers/[customerId]/freeze/route'
import { GET as getOpsCustomer } from './ops/v1/customers/[customerId]/route'
import { POST as removeSecondFactor } from './ops/v1/customers/[customerId]/second-factor/remove/route'
import { POST as unfreezeCustomer } from './ops/v1/customers/[customerId]/unfreeze/route'
import { GET as listOpsCustomers } from './ops/v1/customers/route'
import { POST as searchOpsCustomers } from './ops/v1/customers/search/route'
import { GET as listOpsConversions } from './ops/v1/conversions/route'
import { POST as changeCustomerLevel } from './ops/v1/customers/[customerId]/level/route'
import { GET as getCustomerLimits } from './ops/v1/customers/[customerId]/limits/route'
import { GET as getAuditEntry } from './ops/v1/audit/[auditId]/route'
import { GET as listAuditEntries } from './ops/v1/audit/route'
import { POST as takeAlert } from './ops/v1/alerts/[alertId]/take/route'
import { GET as listAlerts } from './ops/v1/alerts/route'
import { GET as getAlertWatch } from './ops/v1/alerts/watch/route'
import { POST as approveApproval } from './ops/v1/approvals/[approvalId]/approve/route'
import { POST as declineApproval } from './ops/v1/approvals/[approvalId]/decline/route'
import { GET as getApproval } from './ops/v1/approvals/[approvalId]/route'
import { GET as listApprovals } from './ops/v1/approvals/route'
import { POST as approveTravelRule } from './ops/v1/travel-rule/[transferId]/approve/route'
import { POST as askTravelRuleAgain } from './ops/v1/travel-rule/[transferId]/ask-again/route'
import { POST as rejectTravelRule } from './ops/v1/travel-rule/[transferId]/reject/route'
import { GET as getTravelRule } from './ops/v1/travel-rule/[transferId]/route'
import { GET as listTravelRule } from './ops/v1/travel-rule/route'
import { POST as rejectHold } from './ops/v1/holds/[holdId]/reject/route'
import { POST as releaseHold } from './ops/v1/holds/[holdId]/release/route'
import { GET as getHold } from './ops/v1/holds/[holdId]/route'
import { GET as listHolds } from './ops/v1/holds/route'
import { POST as decideKybApplication } from './ops/v1/kyb/applications/[applicationId]/decision/route'
import { GET as getKybApplication } from './ops/v1/kyb/applications/[applicationId]/route'
import { GET as listKybApplications } from './ops/v1/kyb/applications/route'
import { POST as decideKycApplication } from './ops/v1/kyc/applications/[applicationId]/decision/route'
import { POST as cancelOrderAtBroker } from './ops/v1/orders/[orderId]/cancel-at-broker/route'
import { GET as getOpsOrder } from './ops/v1/orders/[orderId]/route'
import { GET as listOpsOrders } from './ops/v1/orders/route'
import { GET as getKycApplication } from './ops/v1/kyc/applications/[applicationId]/route'
import { GET as listKycReviewQueue } from './ops/v1/kyc/applications/route'
import { POST as resolveReconBreak } from './ops/v1/reconciliation/breaks/[breakId]/resolve/route'
import { GET as getReconBreak } from './ops/v1/reconciliation/breaks/[breakId]/route'
import { GET as listReconBreaks } from './ops/v1/reconciliation/breaks/route'
import { GET as getReconStatement } from './ops/v1/reconciliation/statements/[statementId]/route'
import { GET as listReconStatements } from './ops/v1/reconciliation/statements/route'
import { POST as resolveTransfer } from './ops/v1/transfers/[transferId]/resolve/route'
import { GET as getOpsTransfer } from './ops/v1/transfers/[transferId]/route'
import { GET as listOpsTransfers } from './ops/v1/transfers/route'
import { GET as getLedgerHealth } from './ops/v1/ledger/health/route'
import { GET as getJournal } from './ops/v1/ledger/journals/[journalId]/route'
import { GET as listJournals } from './ops/v1/ledger/journals/route'
import { POST as requeueOutboxEvent } from './ops/v1/outbox/events/[eventId]/requeue/route'
import { GET as getOutboxEvent } from './ops/v1/outbox/events/[eventId]/route'
import { GET as listOutboxEvents } from './ops/v1/outbox/events/route'
import { GET as getOutboxSummary } from './ops/v1/outbox/summary/route'
import { PUT as setOutboxSwitch } from './ops/v1/switches/[key]/route'
import { GET as listOutboxSwitches } from './ops/v1/switches/route'
import { GET as getOpsMoney } from './ops/v1/overview/money/route'
import { GET as getOpsOverview } from './ops/v1/overview/route'
import { POST as assignRoles } from './ops/v1/users/[userId]/roles/route'
import { GET as listUsers } from './ops/v1/users/route'
import { GET as listBalances } from './v1/balances/route'
import { GET as getConversion } from './v1/conversions/[conversionId]/route'
import {
  GET as listConversions,
  POST as createConversion,
} from './v1/conversions/route'
import { GET as getPriceHistory } from './v1/instruments/[symbol]/history/route'
import { GET as getQuote } from './v1/instruments/[symbol]/quote/route'
import { GET as listInstruments } from './v1/instruments/route'
import { GET as getPortfolioHistory } from './v1/portfolio/history/route'
import { GET as getPortfolio } from './v1/portfolio/route'
import { POST as createDeposit } from './v1/deposits/route'
import { DELETE as removeDestination } from './v1/destinations/[destinationId]/route'
import {
  GET as listDestinations,
  POST as addDestination,
} from './v1/destinations/route'
import { GET as listFundingSources } from './v1/funding-sources/route'
import { GET as getCapabilities } from './v1/me/capabilities/route'
import { GET as getLimits } from './v1/me/limits/route'
import { POST as confirmAuthenticator } from './v1/me/authenticator/confirm/route'
import { POST as startOtherAuthenticator } from './v1/me/authenticator/other/route'
import {
  GET as getBackupCodes,
  POST as renewBackupCodes,
} from './v1/me/backup-codes/route'
import { GET as getMe } from './v1/me/route'
import { PATCH as renamePasskey } from './v1/me/passkeys/[passkeyId]/route'
import { POST as removePasskey } from './v1/me/passkeys/[passkeyId]/remove/route'
import { POST as startPasskeyEnrolment } from './v1/me/passkeys/options/route'
import { GET as listPasskeys, POST as addPasskey } from './v1/me/passkeys/route'
import { POST as revokeOtherSessions } from './v1/me/sessions/revoke-others/route'
import { PUT as saveBusinessDraft } from './v1/business/draft/route'
import { GET as getBusiness } from './v1/business/route'
import { POST as submitBusiness } from './v1/business/submit/route'
import { PUT as saveOnboardingDraft } from './v1/onboarding/draft/route'
import { GET as getOnboarding } from './v1/onboarding/route'
import { POST as chooseSandboxOutcome } from './v1/onboarding/sandbox/[reference]/route'
import { POST as submitOnboarding } from './v1/onboarding/submit/route'
import { POST as cancelOrder } from './v1/orders/[orderId]/cancel/route'
import { GET as getOrder } from './v1/orders/[orderId]/route'
import { GET as listOrders, POST as placeOrder } from './v1/orders/route'
import { GET as listStepUpMethods } from './v1/step-up/methods/route'
import { POST as startPasskeyStepUp } from './v1/step-up/passkey/options/route'
import { POST as verifyStepUp } from './v1/step-up/verify/route'
import { GET as getTransfer } from './v1/transfers/[transferId]/route'
import { GET as listTransfers } from './v1/transfers/route'
import { POST as createWithdrawal } from './v1/withdrawals/route'
import { GET as getVersion } from './version/route'
import {
  GET as listApiKeys,
  POST as createApiKey,
} from './ops/v1/api-keys/route'
import { GET as getApiKey } from './ops/v1/api-keys/[keyId]/route'
import { POST as rotateApiKey } from './ops/v1/api-keys/[keyId]/rotate/route'
import { POST as revokeApiKey } from './ops/v1/api-keys/[keyId]/revoke/route'
import {
  GET as listWebhookEndpoints,
  POST as createWebhookEndpoint,
} from './ops/v1/webhooks/route'
import { GET as getWebhookEndpoint } from './ops/v1/webhooks/[endpointId]/route'
import { POST as rotateWebhookSecret } from './ops/v1/webhooks/[endpointId]/rotate-secret/route'
import { POST as setWebhookEndpointStatus } from './ops/v1/webhooks/[endpointId]/status/route'
import { GET as listWebhookDeliveries } from './ops/v1/webhooks/[endpointId]/deliveries/route'
import { GET as getWebhookDelivery } from './ops/v1/webhook-deliveries/[deliveryId]/route'
import { POST as sendWebhookAgain } from './ops/v1/webhook-deliveries/[deliveryId]/send-again/route'
import { GET as listPartnerEvents } from './partner/v1/events/route'
import { GET as getPartnerTransfer } from './partner/v1/transfers/[transferId]/route'
import { GET as listPartnerTransfers } from './partner/v1/transfers/route'

// The routes of the app, called the way Next.js calls them, on a real
// database and with real Better Auth sessions.

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const handlers: Record<string, Handler> = {
  getHealth,
  getVersion,
  getOpenApi,
  getMe,
  getCapabilities,
  getLimits,
  revokeOtherSessions,
  listPasskeys,
  startPasskeyEnrolment,
  addPasskey,
  renamePasskey,
  removePasskey,
  getBackupCodes,
  renewBackupCodes,
  startOtherAuthenticator,
  confirmAuthenticator,
  listStepUpMethods,
  startPasskeyStepUp,
  verifyStepUp,
  listBalances,
  getPortfolio,
  getPortfolioHistory,
  listInstruments,
  getQuote,
  getPriceHistory,
  placeOrder,
  listOrders,
  getOrder,
  cancelOrder,
  createConversion,
  listConversions,
  getConversion,
  getOpsOverview,
  getOpsMoney,
  listUsers,
  assignRoles,
  getOnboarding,
  saveOnboardingDraft,
  submitOnboarding,
  chooseSandboxOutcome,
  getBusiness,
  saveBusinessDraft,
  submitBusiness,
  listKybApplications,
  getKybApplication,
  decideKybApplication,
  listKycReviewQueue,
  getKycApplication,
  decideKycApplication,
  listHolds,
  getHold,
  releaseHold,
  rejectHold,
  listTravelRule,
  getTravelRule,
  approveTravelRule,
  rejectTravelRule,
  askTravelRuleAgain,
  listApprovals,
  getApproval,
  approveApproval,
  declineApproval,
  listOpsTransfers,
  getOpsTransfer,
  resolveTransfer,
  getCustomerLimits,
  changeCustomerLevel,
  listOpsOrders,
  getOpsOrder,
  cancelOrderAtBroker,
  listOpsConversions,
  getOpsConversion,
  listOpsCustomers,
  searchOpsCustomers,
  getOpsCustomer,
  freezeCustomer,
  unfreezeCustomer,
  removeSecondFactor,
  pollConversionAgain,
  listReconStatements,
  getReconStatement,
  listReconBreaks,
  getReconBreak,
  resolveReconBreak,
  listAlerts,
  getAlertWatch,
  takeAlert,
  getOutboxSummary,
  listOutboxEvents,
  getOutboxEvent,
  requeueOutboxEvent,
  listOutboxSwitches,
  setOutboxSwitch,
  getLedgerHealth,
  listJournals,
  getJournal,
  listAuditEntries,
  getAuditEntry,
  listFundingSources,
  createDeposit,
  createWithdrawal,
  listTransfers,
  getTransfer,
  listDestinations,
  addDestination,
  removeDestination,
  listApiKeys,
  getApiKey,
  createApiKey,
  rotateApiKey,
  revokeApiKey,
  listWebhookEndpoints,
  getWebhookEndpoint,
  createWebhookEndpoint,
  rotateWebhookSecret,
  setWebhookEndpointStatus,
  listWebhookDeliveries,
  getWebhookDelivery,
  sendWebhookAgain,
  listPartnerTransfers,
  getPartnerTransfer,
  listPartnerEvents,
}

let t: TestDb
let testAuth: TestAuth
let clock = new Date()

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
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

// Open holds for the samples of the routes that decide one. Each call
// takes a hold of its own, so a decision in one test leaves the next
// one an open hold to work on.
const openHolds: string[] = []
let readHoldId = ''
beforeAll(async () => {
  readHoldId = (await openTestHold(t)).id
  for (let i = 0; i < 24; i += 1) openHolds.push((await openTestHold(t)).id)
})
const nextOpenHold = () => {
  const holdId = openHolds.shift()
  if (!holdId) throw new Error('Open more holds for the samples')
  return holdId
}

// Parked transfers for the samples of the route that resolves one, one
// per call, as for the holds above
const parkedTransfers: string[] = []
let readTransferId = ''
beforeAll(async () => {
  readTransferId = (await parkedTestDeposit(t)).id
  for (let i = 0; i < 16; i += 1) {
    parkedTransfers.push((await parkedTestDeposit(t)).id)
  }
})
// Customers on the level everybody starts on, one per call for the route
// that changes it. And accounts to freeze, and frozen ones to let go on
const newCustomers: string[] = []
const openAccounts: Pick<Customer, 'id' | 'version'>[] = []
const frozenAccounts: Pick<Customer, 'id' | 'version'>[] = []
// Accounts with an authenticator app that staff can ask to take away
const accountsWithApp: Pick<Customer, 'id' | 'version'>[] = []
let readCustomerId = ''
beforeAll(async () => {
  readCustomerId = (await createTestCustomer(t)).id
  for (let i = 0; i < 12; i += 1) {
    newCustomers.push((await createTestCustomer(t)).id)
    openAccounts.push(await createTestCustomer(t))
    frozenAccounts.push(await createTestCustomer(t, { status: 'restricted' }))
    const { id: userId } = await createTestUser(testAuth, t, {
      totpSecret: 'an-app-that-got-lost',
    })
    accountsWithApp.push(await createTestCustomer(t, { userId }))
  }
})
// Sends whose Travel Rule record waits for a person, one per call too
const reviewedSends: string[] = []
let readSendId = ''
beforeAll(async () => {
  readSendId = (await reviewedTestSend(t)).id
  for (let i = 0; i < 32; i += 1) {
    reviewedSends.push((await reviewedTestSend(t)).id)
  }
})
// Requests for a second person, asked for by a reviewer of their own
const requests: string[] = []
beforeAll(async () => {
  await withTx(t.db, (tx) =>
    setRoles(tx, {
      userId: 'someone_else',
      roles: ['ops_reviewer'],
      grantedBy: 'test',
    })
  )
  for (let i = 0; i < 24; i += 1) {
    const hold = await openTestHold(t)
    const { id } = await withTx(t.db, async (tx) => {
      const [customer] = await tx
        .select({ userId: customers.userId })
        .from(customers)
        .where(eq(customers.id, hold.customerId))
      return fileApproval(tx, {
        ask: { action: 'hold.release', payload: { direction: 'out' } },
        subject: {
          id: hold.id,
          version: hold.version,
          aboutUserId: customer.userId,
          money: hold,
        },
        requestedBy: 'someone_else',
        now: clock,
      })
    })
    requests.push(id)
  }
})
/** An answer to a request of its own. */
const answerRequest = () => ({
  params: { approvalId: nextOf(requests, 'requests') },
  body: { expectedVersion: 1 },
})

/** A decision on a record in review: written, then left for a person. */
const decideOnSend = (note?: string) => ({
  params: { transferId: nextOf(reviewedSends, 'sends in review') },
  body: { expectedVersion: 2, ...(note ? { note } : {}) },
})

const nextParkedTransfer = () => {
  const transferId = parkedTransfers.shift()
  if (!transferId) throw new Error('Park more transfers for the samples')
  return transferId
}

// Orders, conversions and breaks that wait for a person, for the
// samples of the routes that act on one. Each call takes one of its own.
const stuckOrders: { id: string; version: number }[] = []
const stuckConversions: { id: string; version: number }[] = []
const openBreaks: string[] = []
beforeAll(async () => {
  for (let i = 0; i < 12; i += 1) {
    openBreaks.push((await openTestBreak(t)).id)
    stuckOrders.push(await placeTestOrder(t, { now: clock }))
    stuckConversions.push(await submitTestConversion(t, { now: clock }))
  }
})
const nextOf = <T>(pool: T[], what: string) => {
  const next = pool.shift()
  if (!next) throw new Error(`Make more stuck ${what} for the samples`)
  return next
}

// Dead events for the samples of the requeue route, one per call, and
// switches nobody has set for the samples of the switch route. The
// sample turns a switch off, so nothing in this file stops running.
const deadEvents: string[] = []
beforeAll(async () => {
  for (let i = 0; i < 12; i += 1) {
    const { eventId } = await append(t.db, {
      aggregateType: 'transfer',
      aggregateId: crypto.randomUUID(),
      type: 'example.noop',
      key: 'sample',
    })
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 33 })
      .where(eq(outboxEvents.eventId, eventId))
    deadEvents.push(eventId)
  }
})
const nextDeadEvent = () => {
  const eventId = deadEvents.shift()
  if (!eventId) throw new Error('Kill more events for the samples')
  return eventId
}
// API keys and webhook endpoints for the samples that act on one, one
// per call. The endpoints that are paused by a sample start active, and
// the others start paused, so the active ones stay few.
const keysToAct: string[] = []
const endpointsToRotate: string[] = []
const endpointsToPause: string[] = []
let partnerKey = ''
beforeAll(async () => {
  const makeKey = async (scopes: ApiKeyScope[]) => {
    const key = newApiKey()
    const [row] = await t.db
      .insert(apiKeys)
      .values({
        name: 'Sample',
        prefix: key.prefix,
        secretHash: hashApiKeySecret(key.secret),
        scopes,
        createdBy: 'test',
      })
      .returning()
    return { id: row.id, text: key.text }
  }
  for (let i = 0; i < 40; i += 1) {
    keysToAct.push((await makeKey(['transfers:read'])).id)
  }
  partnerKey = (await makeKey(['transfers:read', 'events:read'])).text
  const makeEndpoint = async (status: 'active' | 'paused') => {
    const id = crypto.randomUUID()
    await t.db.insert(webhookEndpoints).values({
      id,
      url: 'https://hooks.example.org/in',
      eventTypes: ['transfer.settled'],
      secretBox: sealSecret(newWebhookSecret(), id),
      status,
      createdBy: 'test',
    })
    return id
  }
  for (let i = 0; i < 20; i += 1) {
    endpointsToRotate.push(await makeEndpoint('paused'))
  }
  // Few: each call that is let through pauses one, and the step-up
  // test needs room under the limit of active endpoints to add one
  for (let i = 0; i < 8; i += 1) {
    endpointsToPause.push(await makeEndpoint('active'))
  }
})

const unsetSwitches = outboxHandlers.types().map(handlerPausedSwitch)
const nextUnsetSwitch = () => {
  const key = unsetSwitches.shift()
  if (!key) throw new Error('No switch is left that nobody has set')
  return key
}

/** Moves the clock to the next authenticator code. */
const nextCode = () => {
  clock = new Date(clock.getTime() + 30_000)
}

interface Person {
  id: string
  email: string
  password: string
  totpSecret: string
  cookie: string
}

/** A signed-in user with an authenticator and the given roles. */
async function person(roles: Role[] = [], name?: string): Promise<Person> {
  const totpSecret = `api-test-${crypto.randomUUID()}`
  const user = await createTestUser(testAuth, t, {
    totpSecret,
    ...(name ? { name } : {}),
  })
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  const cookie = await signIn(testAuth, user)
  return {
    id: user.id,
    email: user.email,
    password: user.password,
    totpSecret,
    cookie,
  }
}

interface CallOptions {
  cookie?: string
  /** An Authorization header, as another system sends its key. */
  bearer?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  key?: string
}

/** Calls the route of an operation. An idempotent one gets a key. */
function call(operationId: string, options: CallOptions = {}) {
  const contract = contracts.find((c) => c.operationId === operationId)
  if (!contract) throw new Error(`No contract named ${operationId}`)
  const path = contract.path.replace(
    /\{(\w+)\}/g,
    (_, name: string) => options.params?.[name] ?? ''
  )
  const query = options.query ? `?${new URLSearchParams(options.query)}` : ''
  const headers = new Headers({ origin: TEST_ORIGIN })
  if (options.cookie) headers.set('cookie', options.cookie)
  if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`)
  if (options.body !== undefined)
    headers.set('content-type', 'application/json')
  if (contract.idempotent) {
    headers.set(IDEMPOTENCY_KEY_HEADER, options.key ?? crypto.randomUUID())
  }
  return handlers[operationId](
    new Request(`${TEST_ORIGIN}${path}${query}`, {
      method: contract.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { params: Promise.resolve(options.params ?? {}) }
  )
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

/**
 * Verifies for a scope through the API, with the code of the moment. Where
 * a code covers one request, `request` is that one.
 */
async function verify(
  who: Person,
  scope: StepUpScope,
  request?: Pick<CallOptions, 'params' | 'body'>
) {
  nextCode()
  const response = await call('verifyStepUp', {
    cookie: who.cookie,
    body: {
      scope,
      request: request && { params: request.params, body: request.body },
      method: 'totp',
      code: await currentTotp(who.totpSecret, clock),
    },
  })
  expect(response.status).toBe(200)
  return response
}

const onboardingAnswers = {
  residenceCountry: 'PT',
  employmentStatus: 'employed',
  sourceOfFunds: 'salary',
  politicallyExposed: false,
}

/**
 * A sample request, and the answers other than success and 422 that a
 * caller the route lets in may get for it.
 */
interface Sample extends CallOptions {
  /**
   * Statuses beyond the contract's success and 422, each one a problem
   * the contract lists: a 404 for an id that names no record, a 409 for
   * a record that cannot take the action. Name only what this sample
   * really gets, so a new answer fails the matrix until someone looks.
   */
  alsoAccept?: readonly number[]
  /**
   * In the matrix, a customer calls it before they are verified, as
   * onboarding is. Otherwise a verified customer with money calls it.
   */
  newCustomer?: true
}

/** The request of a sample, without what the matrix reads. */
const requestOf = (sample: Sample): CallOptions => ({
  cookie: sample.cookie,
  params: sample.params,
  query: sample.query,
  body: sample.body,
  key: sample.key,
})

/**
 * A valid request for each route that needs a session, so the tests
 * below can call them all. A new route has to be added here, or the
 * completeness checks fail.
 */
const samples: Record<string, (target: Person) => Sample> = {
  getMe: () => ({}),
  getCapabilities: () => ({}),
  getLimits: () => ({}),
  revokeOtherSessions: () => ({}),
  listPasskeys: () => ({}),
  startPasskeyEnrolment: () => ({}),
  // Read as a passkey, and refused: no challenge has this id. What a
  // real one does is in better-auth/passkeys.integration.test.ts.
  addPasskey: () => ({
    body: {
      challengeId: crypto.randomUUID(),
      response: {
        id: 'AAAA',
        rawId: 'AAAA',
        type: 'public-key',
        response: { clientDataJSON: 'AAAA', attestationObject: 'AAAA' },
      },
    },
  }),
  renamePasskey: () => ({
    params: { passkeyId: crypto.randomUUID() },
    body: { name: 'Laptop' },
    alsoAccept: [404],
  }),
  removePasskey: () => ({
    params: { passkeyId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  getBackupCodes: () => ({}),
  // Nobody here has an authenticator app, or came in with a backup code
  renewBackupCodes: () => ({ alsoAccept: [409] }),
  startOtherAuthenticator: () => ({ alsoAccept: [409] }),
  confirmAuthenticator: () => ({
    body: { code: '000000' },
    alsoAccept: [409],
  }),
  listStepUpMethods: () => ({}),
  startPasskeyStepUp: () => ({
    body: { scope: 'security:change' },
    alsoAccept: [409],
  }),
  verifyStepUp: () => ({
    body: { scope: 'security:change', method: 'totp', code: '000000' },
  }),
  listBalances: () => ({}),
  getPortfolio: () => ({}),
  getPortfolioHistory: () => ({ query: { range: '1W' } }),
  listInstruments: () => ({}),
  getQuote: () => ({ params: { symbol: 'ACME' } }),
  getPriceHistory: () => ({
    params: { symbol: 'ACME' },
    query: { range: '1D' },
  }),
  placeOrder: () => ({
    body: { symbol: 'ACME', side: 'buy', type: 'market', quantity: '1' },
  }),
  listOrders: () => ({}),
  getOrder: () => ({
    params: { orderId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  cancelOrder: () => ({
    params: { orderId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  createConversion: () => ({ body: { direction: 'mint', amount: '10.00' } }),
  listConversions: () => ({}),
  getConversion: () => ({
    params: { conversionId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  getOpsOverview: () => ({}),
  getOpsMoney: () => ({}),
  listUsers: () => ({}),
  assignRoles: (target) => ({
    params: { userId: target.id },
    body: { roles: ['auditor'] },
  }),
  getOnboarding: () => ({}),
  saveOnboardingDraft: () => ({ body: onboardingAnswers, newCustomer: true }),
  submitOnboarding: () => ({ body: onboardingAnswers, newCustomer: true }),
  chooseSandboxOutcome: () => ({
    params: { reference: 'mock_kyc_unknown' },
    body: { outcome: 'approve' },
    alsoAccept: [404],
  }),
  getBusiness: () => ({}),
  saveBusinessDraft: () => ({ body: DETAILS, newCustomer: true }),
  submitBusiness: () => ({ body: DETAILS, newCustomer: true }),
  listKybApplications: () => ({}),
  getKybApplication: () => ({
    params: { applicationId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  decideKybApplication: () => ({
    params: { applicationId: crypto.randomUUID() },
    body: { decision: 'approve', expectedVersion: 1 },
    alsoAccept: [404],
  }),
  listKycReviewQueue: () => ({}),
  getKycApplication: () => ({
    params: { applicationId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  decideKycApplication: () => ({
    params: { applicationId: crypto.randomUUID() },
    body: { decision: 'approve', expectedVersion: 1 },
    alsoAccept: [404],
  }),
  listHolds: () => ({}),
  getHold: () => ({ params: { holdId: readHoldId } }),
  releaseHold: () => ({
    params: { holdId: nextOpenHold() },
    body: { expectedVersion: 1, note: 'FITS_CUSTOMER' },
  }),
  rejectHold: () => ({
    params: { holdId: nextOpenHold() },
    body: { expectedVersion: 1, note: 'OUTSIDE_POLICY' },
  }),
  listTravelRule: () => ({}),
  getTravelRule: () => ({ params: { transferId: readSendId } }),
  approveTravelRule: () => decideOnSend('DATA_SENT_ANOTHER_WAY'),
  rejectTravelRule: () => decideOnSend('CUSTOMER_REQUEST'),
  // Nothing to ask of a provider that is not on the list
  askTravelRuleAgain: () => ({ ...decideOnSend(), alsoAccept: [409] }),
  listApprovals: () => ({}),
  getApproval: () => ({
    params: { approvalId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  approveApproval: answerRequest,
  declineApproval: answerRequest,
  listOpsTransfers: () => ({}),
  getOpsTransfer: () => ({ params: { transferId: readTransferId } }),
  resolveTransfer: () => ({
    params: { transferId: nextParkedTransfer() },
    // Created and then parked: version 2
    body: { to: 'failed', note: 'DUPLICATE', expectedVersion: 2 },
  }),
  getCustomerLimits: () => ({ params: { customerId: readCustomerId } }),
  changeCustomerLevel: () => ({
    params: { customerId: nextOf(newCustomers, 'customers') },
    body: { to: 'standard', note: 'LONG_HISTORY', expectedVersion: 0 },
  }),
  listOpsOrders: () => ({}),
  getOpsOrder: () => ({
    params: { orderId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  cancelOrderAtBroker: () => {
    const order = nextOf(stuckOrders, 'orders')
    return {
      params: { orderId: order.id },
      body: { expectedVersion: order.version, note: 'BROKER_NO_FINAL_ANSWER' },
    }
  },
  listOpsConversions: () => ({}),
  listOpsCustomers: () => ({}),
  searchOpsCustomers: () => ({ body: { search: 'nobody.at.all@example.org' } }),
  // What they answer about a customer who exists is in
  // ops/v1/customers/customers.integration.test.ts
  getOpsCustomer: () => ({
    params: { customerId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  freezeCustomer: () => {
    const { id, version } = nextOf(openAccounts, 'accounts')
    return {
      params: { customerId: id },
      body: { expectedVersion: version, reason: 'TAKEOVER_REPORTED' },
    }
  },
  unfreezeCustomer: () => {
    const { id, version } = nextOf(frozenAccounts, 'frozen accounts')
    return {
      params: { customerId: id },
      body: { expectedVersion: version, reason: 'CUSTOMER_IDENTIFIED' },
    }
  },
  removeSecondFactor: () => {
    const { id, version } = nextOf(accountsWithApp, 'accounts with an app')
    return {
      params: { customerId: id },
      body: { expectedVersion: version, checked: 'IN_PERSON' },
    }
  },
  getOpsConversion: () => ({
    params: { conversionId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  pollConversionAgain: () => {
    const conversion = nextOf(stuckConversions, 'conversions')
    return {
      params: { conversionId: conversion.id },
      body: {
        expectedVersion: conversion.version,
        note: 'ISSUER_STILL_WORKING',
      },
    }
  },
  listReconStatements: () => ({}),
  getReconStatement: () => ({
    params: { statementId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  listReconBreaks: () => ({}),
  getReconBreak: () => ({
    params: { breakId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  resolveReconBreak: () => ({
    params: { breakId: nextOf(openBreaks, 'breaks') },
    body: { reason: 'EXPLAINED_OUTSIDE', expectedVersion: 1 },
  }),
  listAlerts: () => ({}),
  getAlertWatch: () => ({}),
  takeAlert: () => ({
    params: { alertId: crypto.randomUUID() },
    body: { expectedVersion: 1 },
    alsoAccept: [404],
  }),
  getOutboxSummary: () => ({}),
  listOutboxEvents: () => ({}),
  getOutboxEvent: () => ({
    params: { eventId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  requeueOutboxEvent: () => ({
    params: { eventId: nextDeadEvent() },
    // A dead event with every attempt used: 33 * 4 + 3 + 1
    body: { note: 'FIX_RELEASED', expectedVersion: 136 },
  }),
  listOutboxSwitches: () => ({}),
  setOutboxSwitch: () => ({
    params: { key: nextUnsetSwitch() },
    body: { value: false, note: 'CAUSE_FIXED', expectedVersion: 0 },
  }),
  getLedgerHealth: () => ({}),
  listJournals: () => ({}),
  getJournal: () => ({
    params: { journalId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  listAuditEntries: () => ({}),
  getAuditEntry: () => ({
    params: { auditId: '999999999' },
    alsoAccept: [404],
  }),
  listFundingSources: () => ({}),
  createDeposit: () => ({
    body: { amount: '25.00', fundingSourceId: 'fs_demo_checking' },
  }),
  createWithdrawal: () => ({
    body: { amount: '25.00', fundingSourceId: 'fs_demo_checking' },
  }),
  listTransfers: () => ({}),
  getTransfer: () => ({
    params: { transferId: '00000000-0000-4000-8000-000000000000' },
    alsoAccept: [404],
  }),
  listDestinations: () => ({}),
  addDestination: () => ({
    body: {
      label: 'My wallet',
      address: `0x${'ab'.repeat(20)}`,
      details: { heldBy: 'self_hosted', recipient: 'self' },
    },
  }),
  removeDestination: () => ({
    params: { destinationId: '00000000-0000-4000-8000-000000000000' },
    alsoAccept: [404],
  }),
  listApiKeys: () => ({}),
  getApiKey: () => ({
    params: { keyId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  createApiKey: () => ({
    body: {
      name: 'Ledger sync',
      scopes: ['transfers:read'],
      expiresInDays: 90,
    },
  }),
  rotateApiKey: () => ({
    params: { keyId: nextOf(keysToAct, 'keys') },
    body: { expectedVersion: 1, overlap: '1h' },
  }),
  revokeApiKey: () => ({
    params: { keyId: nextOf(keysToAct, 'keys') },
    body: { expectedVersion: 1 },
  }),
  listWebhookEndpoints: () => ({}),
  getWebhookEndpoint: () => ({
    params: { endpointId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  createWebhookEndpoint: () => ({
    body: {
      url: 'https://hooks.example.org/payments',
      eventTypes: ['transfer.settled'],
    },
  }),
  rotateWebhookSecret: () => ({
    params: { endpointId: nextOf(endpointsToRotate, 'endpoints') },
    body: { expectedVersion: 1, overlap: 'none' },
  }),
  setWebhookEndpointStatus: () => ({
    params: { endpointId: nextOf(endpointsToPause, 'endpoints') },
    body: { expectedVersion: 1, status: 'paused' },
  }),
  listWebhookDeliveries: () => ({
    params: { endpointId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  getWebhookDelivery: () => ({
    params: { deliveryId: crypto.randomUUID() },
    alsoAccept: [404],
  }),
  sendWebhookAgain: () => ({
    params: { deliveryId: crypto.randomUUID() },
    body: { expectedVersion: 1 },
    alsoAccept: [404],
  }),
}

/** A valid request for each route of the partner API. */
const partnerSamples: Record<string, () => CallOptions> = {
  listPartnerTransfers: () => ({}),
  getPartnerTransfer: () => ({ params: { transferId: readTransferId } }),
  listPartnerEvents: () => ({}),
}

/** The status a contract answers with when it succeeds. */
const successOf = (contract: RouteContract) =>
  Number(Object.keys(contract.responses)[0])

/** Whether a route is for customers only. */
const isForCustomers = (contract: RouteContract) =>
  (contract.problems ?? []).some(
    (problem) => problem.code === 'CUSTOMER_REQUIRED'
  )

/**
 * Someone who can get past a route's own checks: a verified customer
 * with money for a route that is for customers, an admin otherwise.
 */
async function callerFor(contract: RouteContract): Promise<Person> {
  if (!isForCustomers(contract)) return person(['ops_admin'])
  return readyCustomer()
}

/** A verified customer with 1,000.00 USD to spend. */
async function readyCustomer(): Promise<Person> {
  const customer = await person(['customer'])
  await t.db
    .update(customers)
    .set({ verifiedAt: clock })
    .where(eq(customers.userId, customer.id))
  const record = await customerOfUser(t.db, customer.id)
  await fundTestCustomer(t, record!.id, 1_000_00n)
  return customer
}

// The demo's routes answer 404 before anything else outside demo mode,
// which this file runs in. demo/demo.integration.test.ts calls them in
// demo mode, with the demo people.
const isDemoRoute = (contract: RouteContract) =>
  contract.path.startsWith('/api/demo/')
const sessionContracts = contracts.filter(
  (contract) => contract.auth === 'session' && !isDemoRoute(contract)
)
const stepUpContracts = contracts.filter((contract) => contract.stepUp)

describe('system routes', () => {
  it('report health with the database reachable', async () => {
    const response = await call('getHealth')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ok',
      database: 'ok',
      // Unreachable, it is in v1/balances/unreachable.integration.test.ts
      ...(!onPostgres && { ledger: 'ok' }),
    })
  })

  it('report health without a database as healthy and not configured', async () => {
    // As in production without DATABASE_URL: asking for the database
    // client is itself an error
    setRouteRuntime({
      databaseConfigured: false,
      get db(): never {
        throw new EnvError('DATABASE_URL is not set')
      },
      get auth(): never {
        throw new EnvError('DATABASE_URL is not set')
      },
      stepUpEnforcement: 'on',
      now: () => clock,
    })
    try {
      const response = await call('getHealth')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        status: 'ok',
        database: 'not_configured',
      })
      // The other public routes answer too
      expect((await call('getVersion')).status).toBe(200)
      expect((await call('getOpenApi')).status).toBe(200)

      // And every route that needs the database says so, calmly
      for (const contract of sessionContracts) {
        const response = await call(contract.operationId, {
          params: { userId: 'anyone' },
          body: contract.request.body ? {} : undefined,
        })
        expect(response.status, contract.operationId).toBe(503)
        expect((await problemOf(response)).code).toBe('DATABASE_NOT_CONFIGURED')
      }
    } finally {
      setRouteRuntime({
        databaseConfigured: true,
        db: t.db,
        auth: testAuth.adapter,
        stepUpEnforcement: 'on',
        now: () => clock,
      })
    }
  })

  it('report the version', async () => {
    const response = await call('getVersion')
    expect(await response.json()).toMatchObject({
      name: siteConfig.name,
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      commit: null,
      demo: false,
    })
  })

  it('serve the OpenAPI document that is committed', async () => {
    const response = await call('getOpenApi')
    expect(response.status).toBe(200)
    const committed = JSON.parse(
      readFileSync(
        new URL('../../../openapi/openapi.json', import.meta.url),
        'utf8'
      )
    )
    expect(await response.json()).toEqual(committed)
    expect(Object.keys(committed.paths)).toHaveLength(
      new Set(contracts.map((contract) => contract.path)).size
    )
  })
})

describe('every route that needs a session', () => {
  it('has a sample request in this file', () => {
    expect(Object.keys(samples).sort()).toEqual(
      sessionContracts.map((contract) => contract.operationId).sort()
    )
  })

  it.each(sessionContracts.map((contract) => contract.operationId))(
    '%s answers 401 without one',
    async (operationId) => {
      const target = await person()
      const response = await call(
        operationId,
        requestOf(samples[operationId](target))
      )
      expect(response.status).toBe(401)
      expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
    }
  )
})

const keyedContracts = contracts.filter(
  (contract) => contract.auth === 'api_key'
)

describe('API keys and sessions stay apart', () => {
  it('has a sample for every partner route', () => {
    expect(Object.keys(partnerSamples).sort()).toEqual(
      keyedContracts.map((contract) => contract.operationId).sort()
    )
  })

  it.each(keyedContracts.map((contract) => contract.operationId))(
    '%s answers to a key with its scope',
    async (operationId) => {
      const response = await call(operationId, {
        ...partnerSamples[operationId](),
        bearer: partnerKey,
      })
      expect(response.status).toBe(200)
    }
  )

  it.each(keyedContracts.map((contract) => contract.operationId))(
    "%s answers 401 to a session, an admin's too",
    async (operationId) => {
      const admin = await person(['ops_admin'])
      const response = await call(operationId, {
        ...partnerSamples[operationId](),
        cookie: admin.cookie,
      })
      expect(response.status).toBe(401)
      expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
    }
  )

  it.each(sessionContracts.map((contract) => contract.operationId))(
    '%s answers 401 to an API key',
    async (operationId) => {
      const target = await person()
      const response = await call(operationId, {
        ...requestOf(samples[operationId](target)),
        bearer: partnerKey,
      })
      expect(response.status).toBe(401)
      expect((await problemOf(response)).code).toBe('UNAUTHENTICATED')
    }
  )
})

describe('roles and routes: the whole matrix', () => {
  const rows = [...ROLES, null].flatMap((role) =>
    sessionContracts.map(
      (contract) => [role ?? 'no role', contract.operationId, contract] as const
    )
  )

  it('covers every permission through at least one route', () => {
    const used = new Set(
      sessionContracts.map((contract) => contract.permission)
    )
    // Opening the console is a page, checked in src/server/pages, and
    // the counts of its home are a route
    for (const permission of PERMISSIONS) {
      expect(used.has(permission), permission).toBe(true)
    }
  })

  it.each(rows)('%s calling %s', async (roleName, operationId, contract) => {
    const roles = roleName === 'no role' ? [] : [roleName as Role]
    const target = await person()
    const sample = samples[operationId](target)
    // A customer who may use every customer route, so a route that
    // should work is seen to work
    const caller =
      roles.includes('customer') && !sample.newCustomer
        ? await readyCustomer()
        : await person(roles)
    const allowed =
      contract.permission === null || can(roles, contract.permission)

    const response = await call(operationId, {
      ...requestOf(sample),
      cookie: caller.cookie,
    })

    expect(response.status).not.toBe(401)
    if (!allowed) {
      expect(response.status).toBe(403)
      expect((await problemOf(response)).code).toBe('FORBIDDEN')
      return
    }
    // Let through by the permission check. A route that needs step-up
    // asks for it before anything else.
    const { status } = response
    if (contract.stepUp && status === 403) {
      expect((await problemOf(response)).code).toBe('STEP_UP_REQUIRED')
      return
    }
    // A customer route answers anyone who is not a customer with
    // CUSTOMER_REQUIRED, and only them
    if (isForCustomers(contract) && !roles.includes('customer')) {
      expect(status).toBe(403)
      expect((await problemOf(response)).code).toBe('CUSTOMER_REQUIRED')
      return
    }
    // Otherwise the contract's success, a 422, or an answer the sample
    // names. A wider check let any listed problem through for every
    // route, and hid a route that answered 404 or 409 where it should
    // have worked.
    const expected = [successOf(contract), 422, ...(sample.alsoAccept ?? [])]
    const problem = status >= 400 ? await problemOf(response) : null
    expect(expected, `${status} ${problem?.code ?? ''}`).toContain(status)
    if (problem && status !== 422) {
      // And a problem the contract documents
      expect(contract.problems ?? []).toContainEqual(
        expect.objectContaining({ status, code: problem.code })
      )
    }
  })

  // The routes for customers: the ones that can answer CUSTOMER_REQUIRED.
  // One test each, so a slow run is a slow route and not a timeout of all
  const forCustomers = sessionContracts.filter((contract) =>
    (contract.problems ?? []).some(
      (problem) => problem.code === 'CUSTOMER_REQUIRED'
    )
  )

  it('has customer routes to check', () => {
    expect(forCustomers.map((contract) => contract.operationId)).toContain(
      'listBalances'
    )
  })

  it.each(forCustomers.map((contract) => [contract.operationId, contract]))(
    'opens %s to customers, and to nobody else',
    async (_, contract) => {
      const target = await person()
      const sample = requestOf(samples[contract.operationId](target))

      const customer = await person(['customer'])
      const asCustomer = await call(contract.operationId, {
        ...sample,
        cookie: customer.cookie,
      })
      if (asCustomer.status === 403) {
        expect((await problemOf(asCustomer)).code).not.toBe('CUSTOMER_REQUIRED')
      }

      // Someone whose customer role was taken away keeps the record
      const former = await person(['customer'])
      await withTx(t.db, (tx) =>
        setRoles(tx, { userId: former.id, roles: [], grantedBy: 'test' })
      )
      expect(await customerOfUser(t.db, former.id)).not.toBeNull()
      if (contract.stepUp) await verify(former, contract.stepUp, sample)
      const refused = await call(contract.operationId, {
        ...sample,
        cookie: former.cookie,
      })
      expect(refused.status, contract.operationId).toBe(403)
      expect((await problemOf(refused)).code).toBe('CUSTOMER_REQUIRED')

      for (const roles of [['ops_reviewer'], ['ops_admin'], ['auditor'], []]) {
        const staff = await person(roles as Role[])
        // Step-up comes before the handler, so verify first
        if (contract.stepUp) await verify(staff, contract.stepUp, sample)
        const response = await call(contract.operationId, {
          ...sample,
          cookie: staff.cookie,
        })
        expect(response.status, contract.operationId).toBe(403)
        expect((await problemOf(response)).code).toBe('CUSTOMER_REQUIRED')
      }
    }
  )

  it('takes a changed role into account on the very next request', async () => {
    const caller = await person(['ops_reviewer'])
    expect((await call('listUsers', { cookie: caller.cookie })).status).toBe(
      200
    )
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: caller.id, roles: [], grantedBy: 'test' })
    )
    expect((await call('listUsers', { cookie: caller.cookie })).status).toBe(
      403
    )
  })
})

describe('step-up: contracts, allowlist and routes agree', () => {
  it('has routes to check', () => {
    expect(stepUpContracts.length).toBeGreaterThanOrEqual(2)
  })

  it.each(
    stepUpContracts.map((contract) => [contract.operationId, contract] as const)
  )(
    '%s challenges for the scope of its contract, and passes with a grant for it',
    async (operationId, contract: RouteContract) => {
      const caller = await callerFor(contract)
      const target = await person()
      const request = {
        ...requestOf(samples[operationId](target)),
        cookie: caller.cookie,
        key: crypto.randomUUID(),
      }
      // Only a person's own passkey can be removed
      if (operationId === 'removePasskey') {
        await t.db.insert(authPasskey).values({
          id: request.params!.passkeyId,
          userId: caller.id,
          credentialID: crypto.randomUUID(),
          publicKey: 'AAAA',
          counter: 0,
          deviceType: 'multiDevice',
          backedUp: true,
        })
      }

      const challenged = await call(operationId, request)
      expect(challenged.status).toBe(403)
      const problem = await problemOf(challenged)
      expect(problem).toMatchObject({
        code: 'STEP_UP_REQUIRED',
        scope: contract.stepUp,
      })

      // The scope the client would look up is the one the server asked for
      const method = contract.method.toLowerCase()
      const allowlist = stepUpRoutes as Record<string, Record<string, string>>
      expect(allowlist[contract.path]?.[method]).toBe(problem.scope)

      // A grant for any other scope changes nothing, and neither does one
      // of this scope for another request. A person can verify ten times
      // in ten minutes, and there are more scopes than that, so the clock
      // moves on past the window between batches.
      const others = new Set(
        stepUpContracts
          .map((other) => other.stepUp!)
          .filter(
            (scope) => scope !== contract.stepUp || coversOneRequest(scope)
          )
      )
      let verified = 0
      for (const scope of others) {
        if (verified > 0 && verified % 8 === 0) {
          clock = new Date(clock.getTime() + 10 * 60_000)
        }
        verified += 1
        await verify(caller, scope, anyRequest(scope))
        expect((await call(operationId, request)).status, scope).toBe(403)
      }

      await verify(caller, contract.stepUp!, request)
      const passed = await call(operationId, request)
      expect(passed.status).toBe(successOf(contract))
    }
  )

  it.each(
    sessionContracts
      .filter((contract) => !contract.stepUp)
      .map((contract) => contract.operationId)
  )('%s never challenges', async (operationId) => {
    const caller = await person(['ops_admin'])
    const target = await person()
    const response = await call(operationId, {
      ...requestOf(samples[operationId](target)),
      cookie: caller.cookie,
    })
    if (response.status >= 400) {
      expect((await problemOf(response)).code).not.toBe('STEP_UP_REQUIRED')
    }
  })
})

describe('GET /api/v1/me', () => {
  it('returns the user, their roles and what those allow', async () => {
    const admin = await person(['ops_admin'])
    const response = await call('getMe', { cookie: admin.cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      user: {
        id: admin.id,
        email: admin.email,
        name: expect.any(String),
        twoFactorEnabled: true,
      },
      roles: ['ops_admin'],
      permissions: [
        'ops:console:access',
        'ops:users:read',
        'ops:roles:assign',
        'ops:customers:read',
        'ops:customers:freeze',
        'ops:customers:unfreeze',
        'ops:second-factor:remove',
        'ops:kyc:read',
        'ops:kyc:decide',
        'ops:kyb:read',
        'ops:kyb:decide',
        'ops:holds:read',
        'ops:holds:decide',
        'ops:travel-rule:read',
        'ops:travel-rule:decide',
        'ops:transfers:read',
        'ops:transfers:resolve',
        'ops:orders:read',
        'ops:orders:resolve',
        'ops:recon:read',
        'ops:recon:resolve',
        'ops:approvals:read',
        'ops:approvals:decide',
        'ops:limits:read',
        'ops:limits:change',
        'ops:outbox:read',
        'ops:outbox:manage',
        'ops:ledger:read',
        'ops:audit:read',
        'ops:alerts:read',
        'ops:alerts:take',
        'ops:integrations:read',
        'ops:integrations:manage',
      ],
      credentialKind: 'session',
      sessionExpiresAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      stepUpEnforced: true,
    })
  })

  it('says so while the step-up kill switch is on, and the routes stop asking', async () => {
    const admin = await person(['ops_admin'])
    const target = await person()
    const runtime = {
      databaseConfigured: true,
      db: t.db,
      auth: testAuth.adapter,
      now: () => clock,
    }
    setRouteRuntime({ ...runtime, stepUpEnforcement: 'off' })
    try {
      const me = await call('getMe', { cookie: admin.cookie })
      expect(await me.json()).toMatchObject({ stepUpEnforced: false })

      // No grant, and the change goes through, with a critical audit row
      const changed = await call('assignRoles', {
        cookie: admin.cookie,
        params: { userId: target.id },
        body: { roles: ['auditor'] },
      })
      expect(changed.status).toBe(200)
      const [bypass] = await t.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'auth.step_up.bypassed'),
            eq(auditLog.actorId, admin.id)
          )
        )
      expect(bypass).toMatchObject({
        severity: 'critical',
        actorType: 'operator',
        entityId: 'assignRoles',
        after: { scope: 'ops:role:assign' },
      })
    } finally {
      setRouteRuntime({ ...runtime, stepUpEnforcement: 'on' })
    }
  })

  it('works for a user with no roles', async () => {
    const nobody = await person()
    const response = await call('getMe', { cookie: nobody.cookie })
    expect(await response.json()).toMatchObject({ roles: [], permissions: [] })
  })
})

describe('GET /api/v1/me/capabilities', () => {
  const allowed = { allowed: true }
  const refused = (reason: string) => ({ allowed: false, reason })
  const every = (capability: unknown) => ({
    deposit: capability,
    withdraw: capability,
    trade: capability,
    convert: capability,
  })

  const capabilitiesOf = async (cookie: string) => {
    const response = await call('getCapabilities', { cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return ((await response.json()) as { capabilities: unknown }).capabilities
  }

  /** What the identity checks will do once they exist. */
  const setCustomer = (
    userId: string,
    patch: Partial<typeof customers.$inferInsert>
  ) => t.db.update(customers).set(patch).where(eq(customers.userId, userId))

  it('refuses everything to a new customer, until identity is verified', async () => {
    const jordan = await person(['customer'])
    expect(await capabilitiesOf(jordan.cookie)).toEqual(
      every(refused('IDENTITY_NOT_VERIFIED'))
    )
  })

  it('opens everything to a verified customer with a second factor', async () => {
    const jordan = await person(['customer'])
    await setCustomer(jordan.id, { verifiedAt: clock })
    expect(await capabilitiesOf(jordan.cookie)).toEqual(every(allowed))
  })

  it('keeps withdrawing closed to a verified customer without a second factor', async () => {
    const sam = await createTestUser(testAuth, t)
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: sam.id, roles: ['customer'], grantedBy: 'test' })
    )
    await setCustomer(sam.id, { verifiedAt: clock })
    const cookie = await signIn(testAuth, sam)

    expect(await capabilitiesOf(cookie)).toEqual({
      ...every(allowed),
      withdraw: refused('SECOND_FACTOR_REQUIRED'),
    })
  })

  it('refuses everything on a restricted and on a closed account', async () => {
    const jordan = await person(['customer'])
    await setCustomer(jordan.id, { verifiedAt: clock, status: 'restricted' })
    expect(await capabilitiesOf(jordan.cookie)).toEqual(
      every(refused('ACCOUNT_RESTRICTED'))
    )

    await setCustomer(jordan.id, { status: 'closed' })
    expect(await capabilitiesOf(jordan.cookie)).toEqual(
      every(refused('ACCOUNT_CLOSED'))
    )
  })

  it('tells a user with a record and no role that this is for customers, until the role is back', async () => {
    const jordan = await person(['customer'])
    await setCustomer(jordan.id, { verifiedAt: clock })
    expect(await capabilitiesOf(jordan.cookie)).toEqual(every(allowed))
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: jordan.id, roles: [], grantedBy: 'test' })
    )
    expect(await capabilitiesOf(jordan.cookie)).toEqual(
      every(refused('CUSTOMER_REQUIRED'))
    )
    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: jordan.id,
        roles: ['customer'],
        grantedBy: 'test',
      })
    )
    expect(await capabilitiesOf(jordan.cookie)).toEqual(every(allowed))
  })

  it('tells staff and users without a role that this is for customers', async () => {
    for (const roles of [['ops_admin'], ['auditor'], []] as Role[][]) {
      const who = await person(roles)
      expect(await capabilitiesOf(who.cookie)).toEqual(
        every(refused('CUSTOMER_REQUIRED'))
      )
    }
  })

  it('follows a change on the very next request', async () => {
    const jordan = await person(['customer'])
    expect(await capabilitiesOf(jordan.cookie)).toEqual(
      every(refused('IDENTITY_NOT_VERIFIED'))
    )
    await setCustomer(jordan.id, { verifiedAt: clock })
    expect(await capabilitiesOf(jordan.cookie)).toEqual(every(allowed))
  })
})

describe('GET /api/v1/balances', () => {
  interface WireBalance {
    asset: { code: string; name: string; kind: string; scale: number }
    available: string
    pending: string
    locked: string
  }

  const balancesOf = async (cookie: string) => {
    const response = await call('listBalances', { cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return ((await response.json()) as { balances: WireBalance[] }).balances
  }

  /** A signed-in customer, and what the ledger calls them. */
  async function customerPerson() {
    const who = await person(['customer'])
    const customer = await customerOfUser(t.db, who.id)
    return { ...who, customerId: customer!.id }
  }

  const postAll = (...journals: Journal[]) =>
    withTx(t.db, (tx) => post(tx, ...journals))

  const usd = { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 }
  const acusd = {
    code: 'ACUSD',
    name: 'Acme USD',
    kind: 'stablecoin',
    scale: 6,
  }

  it('is empty for a customer who has held nothing', async () => {
    const jordan = await customerPerson()
    expect(await balancesOf(jordan.cookie)).toEqual([])
  })

  it('shows a deposit as pending, and as available once it settles', async () => {
    const jordan = await customerPerson()
    const deposit = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      amount: 125_00n,
    }

    await postAll(depositInitiated(deposit))
    expect(await balancesOf(jordan.cookie)).toEqual([
      { asset: usd, available: '0.00', pending: '125.00', locked: '0.00' },
    ])

    await postAll(depositSettled(deposit))
    expect(await balancesOf(jordan.cookie)).toEqual([
      { asset: usd, available: '125.00', pending: '0.00', locked: '0.00' },
    ])
  })

  it('starts background work while money is on its way or set aside, and not at rest', async () => {
    // The overview asks this route again while a deposit is pending. On
    // a quiet deployment that asking is what settles it (ADR 0007).
    const jordan = await customerPerson()
    const kicked = async () => {
      kick.calls = 0
      await balancesOf(jordan.cookie)
      return kick.calls
    }
    expect(await kicked()).toBe(0)

    const deposit = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      amount: 125_00n,
    }
    await postAll(depositInitiated(deposit))
    expect(await kicked()).toBe(1)
    await postAll(depositSettled(deposit))
    expect(await kicked()).toBe(0)

    const withdrawal = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      asset: 'USD',
      amount: 20_00n,
    } as const
    await postAll(withdrawalLocked(withdrawal))
    expect(await kicked()).toBe(1)
    await postAll(withdrawalSettled(withdrawal))
    expect(await kicked()).toBe(0)
  })

  it('shows what a withdrawal has locked, and takes it away once it is sent', async () => {
    const jordan = await customerPerson()
    const withdrawal = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      asset: 'USD',
      amount: 120_50n,
    } as const
    await fundTestCustomer(t, jordan.customerId, 500_00n)

    await postAll(withdrawalLocked(withdrawal))
    expect(await balancesOf(jordan.cookie)).toEqual([
      { asset: usd, available: '379.50', pending: '0.00', locked: '120.50' },
    ])

    await postAll(withdrawalSettled(withdrawal))
    expect(await balancesOf(jordan.cookie)).toEqual([
      { asset: usd, available: '379.50', pending: '0.00', locked: '0.00' },
    ])
  })

  it('shows stablecoin on its way as pending, with every decimal of the asset', async () => {
    const jordan = await customerPerson()
    const mint = {
      conversionId: crypto.randomUUID(),
      customerId: jordan.customerId,
      usdAmount: 50_00n,
    }
    await fundTestCustomer(t, jordan.customerId, 200_00n)

    // Locked, reserved and submitted to the chain: not confirmed yet
    await postAll(mintLocked(mint), mintReserved(mint), mintSubmitted(mint))
    expect(await balancesOf(jordan.cookie)).toEqual([
      { asset: usd, available: '150.00', pending: '0.00', locked: '0.00' },
      {
        asset: acusd,
        available: '0.000000',
        pending: '50.000000',
        locked: '0.000000',
      },
    ])

    await postAll(mintConfirmed(mint))
    expect((await balancesOf(jordan.cookie))[1]).toEqual({
      asset: acusd,
      available: '50.000000',
      pending: '0.000000',
      locked: '0.000000',
    })
  })

  it('lists dollars, then the stablecoin, then shares, and keeps an emptied asset at zero', async () => {
    const jordan = await customerPerson()
    const order = {
      orderId: crypto.randomUUID(),
      customerId: jordan.customerId,
      amount: 300_00n,
    }
    // One and a half shares at 200 dollars each
    const fill = {
      fillId: crypto.randomUUID(),
      customerId: jordan.customerId,
      symbol: 'NOVA',
      quantity: 1_500_000n,
      amount: 300_00n,
    } as const
    const mint = {
      conversionId: crypto.randomUUID(),
      customerId: jordan.customerId,
      usdAmount: 700_00n,
    }
    await fundTestCustomer(t, jordan.customerId, 1_000_00n)
    await postAll(buyLocked(order), buyFilled(fill))
    await postAll(
      mintLocked(mint),
      mintReserved(mint),
      mintSubmitted(mint),
      mintConfirmed(mint)
    )

    const balances = await balancesOf(jordan.cookie)
    expect(balances.map((balance) => balance.asset.code)).toEqual([
      'USD',
      'ACUSD',
      'NOVA',
    ])
    // Every dollar went into shares and stablecoin. The row stays.
    expect(balances[0]).toEqual({
      asset: usd,
      available: '0.00',
      pending: '0.00',
      locked: '0.00',
    })
    expect(balances[2]).toEqual({
      asset: {
        code: 'NOVA',
        name: 'Nova Grid Power',
        kind: 'equity',
        scale: 6,
      },
      available: '1.500000',
      pending: '0.000000',
      locked: '0.000000',
    })
  })

  it('sends amounts as strings, exact far past what a float holds', async () => {
    const jordan = await customerPerson()
    const deposit = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      // More cents than a double can count one by one
      amount: 90_071_992_547_409_930_01n,
    }
    await postAll(depositInitiated(deposit), depositSettled(deposit))

    const [balance] = await balancesOf(jordan.cookie)
    expect(balance.available).toBe('90071992547409930.01')
    for (const amount of [balance.available, balance.pending, balance.locked]) {
      expect(typeof amount).toBe('string')
      expect(amount).toMatch(/^\d+\.\d{2}$/)
    }
  })

  it("shows a customer their own balances and nobody else's", async () => {
    const jordan = await customerPerson()
    const sam = await customerPerson()
    const deposit = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      amount: 42_00n,
    }
    await postAll(depositInitiated(deposit), depositSettled(deposit))

    expect(await balancesOf(sam.cookie)).toEqual([])
    expect((await balancesOf(jordan.cookie))[0].available).toBe('42.00')
  })

  it('answers 403 CUSTOMER_REQUIRED to a member of staff', async () => {
    const riley = await person(['ops_reviewer'])
    const response = await call('listBalances', { cookie: riley.cookie })
    expect(response.status).toBe(403)
    expect(await problemOf(response)).toMatchObject({
      code: 'CUSTOMER_REQUIRED',
      detail: expect.stringContaining('customers'),
    })
  })

  it('still shows the balances of a closed account', async () => {
    const jordan = await customerPerson()
    const deposit = {
      transferId: crypto.randomUUID(),
      customerId: jordan.customerId,
      amount: 10_00n,
    }
    await postAll(depositInitiated(deposit), depositSettled(deposit))
    await t.db
      .update(customers)
      .set({ status: 'closed' })
      .where(eq(customers.id, jordan.customerId))

    expect((await balancesOf(jordan.cookie))[0].available).toBe('10.00')
  })
})

describe('the step-up loop', () => {
  const auditOf = (userId: string, action: string) =>
    t.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.actorId, userId), eq(auditLog.action, action)))
      .orderBy(desc(auditLog.id))

  it('challenge, verify, retry with the same key, success', async () => {
    const jordan = await person(['customer'])
    const otherDevice = await signIn(testAuth, jordan)
    const key = crypto.randomUUID()

    // 1. The protected request is refused, and says what to verify for
    const challenged = await call('revokeOtherSessions', {
      cookie: jordan.cookie,
      key,
    })
    expect(challenged.status).toBe(403)
    expect(await problemOf(challenged)).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'security:change',
    })

    // 2. The methods to offer
    const methods = await call('listStepUpMethods', { cookie: jordan.cookie })
    expect(await methods.json()).toEqual({ methods: ['totp'] })

    // 3. Verify. The answer describes the grant and holds no token.
    const verified = await verify(jordan, 'security:change')
    const grantInfo = await verified.json()
    expect(grantInfo).toEqual({
      scope: 'security:change',
      method: 'totp',
      expiresAt: new Date(clock.getTime() + 600_000).toISOString(),
      singleUse: false,
    })

    // 4. The same request again, same key
    const retried = await call('revokeOtherSessions', {
      cookie: jordan.cookie,
      key,
    })
    expect(retried.status).toBe(200)
    expect(await retried.json()).toEqual({ revoked: 1 })

    // The other device is signed out, this one is not
    expect(
      await testAuth.adapter.getSession(new Headers({ cookie: otherDevice }))
    ).toBeNull()
    expect(
      await testAuth.adapter.getSession(new Headers({ cookie: jordan.cookie }))
    ).not.toBeNull()

    // And there is a trail
    const [revoked] = await auditOf(jordan.id, 'auth.sessions.revoked')
    expect(revoked).toMatchObject({
      actorType: 'user',
      entityType: 'user',
      entityId: jordan.id,
      severity: 'medium',
      trigger: 'api',
      requestId: retried.headers.get('x-request-id'),
      after: { revoked: 1 },
    })
    const [verification] = await auditOf(jordan.id, 'auth.step_up.verified')
    expect(verification).toMatchObject({
      entityType: 'step_up_grant',
      after: { scope: 'security:change', method: 'totp', singleUse: false },
    })

    // 5. Sent a third time, it is answered from the record
    const replayed = await call('revokeOtherSessions', {
      cookie: jordan.cookie,
      key,
    })
    expect(replayed.status).toBe(200)
    expect(replayed.headers.get('idempotent-replayed')).toBe('true')
    expect(await replayed.json()).toEqual({ revoked: 1 })
    expect(await auditOf(jordan.id, 'auth.sessions.revoked')).toHaveLength(1)
  })

  it('keeps the grant on the server, tied to the session that verified', async () => {
    const sam = await person()
    await verify(sam, 'security:change')

    const grants = await t.db
      .select()
      .from(stepUpGrants)
      .where(eq(stepUpGrants.userId, sam.id))
    expect(grants).toHaveLength(1)
    const [session] = await t.db
      .select()
      .from(authSession)
      .where(eq(authSession.userId, sam.id))
    expect(grants[0]).toMatchObject({
      sessionId: session.id,
      scope: 'security:change',
      method: 'totp',
      singleUse: false,
      consumedAt: null,
    })

    // A second sign-in of the same person has to verify for itself
    const secondDevice = await signIn(testAuth, sam)
    const response = await call('revokeOtherSessions', { cookie: secondDevice })
    expect(response.status).toBe(403)
  })

  it('refuses a wrong code, records the try, and gives no grant', async () => {
    const riley = await person()
    const response = await call('verifyStepUp', {
      cookie: riley.cookie,
      body: { scope: 'security:change', method: 'totp', code: '000000' },
    })
    expect(response.status).toBe(422)
    expect(await problemOf(response)).toMatchObject({
      code: 'STEP_UP_FAILED',
      errors: [{ path: 'code', message: expect.any(String) }],
    })

    const [failed] = await auditOf(riley.id, 'auth.step_up.failed')
    expect(failed).toMatchObject({
      severity: 'low',
      after: {
        scope: 'security:change',
        method: 'totp',
        reason: 'invalid_proof',
      },
    })
    expect(
      await t.db
        .select()
        .from(stepUpGrants)
        .where(eq(stepUpGrants.userId, riley.id))
    ).toHaveLength(0)
  })

  /** Something of the console to ask a code for. */
  const forRelease = {
    scope: 'ops:hold:release',
    request: anyRequest('ops:hold:release'),
  } as const

  it("records a code check as staff's when the scope guards the console, a customer's otherwise", async () => {
    const riley = await person(['ops_reviewer'])
    // A wrong code for a console action, then a right one
    const wrong = await call('verifyStepUp', {
      cookie: riley.cookie,
      body: { ...forRelease, method: 'totp', code: '000000' },
    })
    expect((await problemOf(wrong)).code).toBe('STEP_UP_FAILED')
    await verify(riley, forRelease.scope, forRelease.request)
    const [failed] = await auditOf(riley.id, 'auth.step_up.failed')
    const [passed] = await auditOf(riley.id, 'auth.step_up.verified')
    // Filed with the rest of what staff did, not among the customers'
    expect(failed.actorType).toBe('operator')
    expect(passed.actorType).toBe('operator')

    const jordan = await person(['customer'])
    await verify(jordan, 'withdrawal:create', anyRequest('withdrawal:create'))
    const [customers] = await auditOf(jordan.id, 'auth.step_up.verified')
    expect(customers.actorType).toBe('user')
  })

  it('never files a customer as staff, whatever scope they ask a code check for', async () => {
    // The route takes any scope from anyone signed in. A grant for a
    // console scope is no use to a customer, and the record of the
    // check must still say who made it.
    const jordan = await person(['customer'])
    const wrong = await call('verifyStepUp', {
      cookie: jordan.cookie,
      body: { ...forRelease, method: 'totp', code: '000000' },
    })
    expect((await problemOf(wrong)).code).toBe('STEP_UP_FAILED')
    await verify(jordan, forRelease.scope, forRelease.request)
    const [failed] = await auditOf(jordan.id, 'auth.step_up.failed')
    const [passed] = await auditOf(jordan.id, 'auth.step_up.verified')
    expect(failed.actorType).toBe('user')
    expect(passed.actorType).toBe('user')
  })

  it('accepts a code once: the second use is refused, for any scope', async () => {
    const morgan = await person()
    nextCode()
    const code = await currentTotp(morgan.totpSecret, clock)
    const send = (scope: StepUpScope) =>
      call('verifyStepUp', {
        cookie: morgan.cookie,
        body: { scope, request: anyRequest(scope), method: 'totp', code },
      })

    expect((await send('security:change')).status).toBe(200)
    for (const scope of ['security:change', 'ops:role:assign'] as const) {
      const replay = await send(scope)
      expect(replay.status).toBe(422)
      expect(await problemOf(replay)).toMatchObject({
        code: 'STEP_UP_FAILED',
        detail: expect.stringContaining('already used'),
      })
    }
    const [failed] = await auditOf(morgan.id, 'auth.step_up.failed')
    expect(failed.after).toMatchObject({ reason: 'replayed' })
  })

  it('wants to know which request a code is for, before it looks at the code', async () => {
    const morgan = await person()
    nextCode()
    const code = await currentTotp(morgan.totpSecret, clock)
    const ask = (scope: StepUpScope, request?: ApprovedRequest) =>
      call('verifyStepUp', {
        cookie: morgan.cookie,
        body: { scope, request, method: 'totp', code },
      })
    const scope = 'withdrawal:create'

    const silent = await ask(scope)
    expect(silent.status).toBe(422)
    expect(await problemOf(silent)).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'request', message: expect.any(String) }],
    })
    // One the route would not take is no request either
    const wrong = await ask(scope, { body: { amount: '5.00' } })
    expect(wrong.status).toBe(422)
    expect((await problemOf(wrong)).code).toBe('VALIDATION_FAILED')
    expect(
      await t.db.$count(stepUpGrants, eq(stepUpGrants.userId, morgan.id))
    ).toBe(0)

    // Neither used the code up
    expect((await ask(scope, anyRequest(scope))).status).toBe(200)
  })

  it('refuses a malformed code before it reaches the check', async () => {
    const avery = await person()
    for (const code of ['12345', '1234567', 'abcdef', '']) {
      const response = await call('verifyStepUp', {
        cookie: avery.cookie,
        body: { scope: 'security:change', method: 'totp', code },
      })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
    }
  })

  it('tells a user without an authenticator to set one up', async () => {
    const user = await createTestUser(testAuth, t)
    const cookie = await signIn(testAuth, user)

    expect(await (await call('listStepUpMethods', { cookie })).json()).toEqual({
      methods: [],
    })
    const response = await call('verifyStepUp', {
      cookie,
      body: { scope: 'security:change', method: 'totp', code: '123456' },
    })
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('STEP_UP_NOT_ENROLLED')
  })

  it('refuses a proof of a kind this provider does not check', async () => {
    const who = await person()
    const response = await call('verifyStepUp', {
      cookie: who.cookie,
      body: { scope: 'security:change', method: 'provider' },
    })
    expect(response.status).toBe(400)
    expect((await problemOf(response)).code).toBe('STEP_UP_NOT_SUPPORTED')
  })

  it('limits how often a user can try', async () => {
    const who = await person()
    const statuses: number[] = []
    for (let i = 0; i < 11; i += 1) {
      const response = await call('verifyStepUp', {
        cookie: who.cookie,
        body: { scope: 'security:change', method: 'totp', code: '000000' },
      })
      statuses.push(response.status)
    }
    expect(statuses.slice(0, 10)).toEqual(Array<number>(10).fill(422))
    expect(statuses[10]).toBe(429)
  })
})

describe('POST /api/ops/v1/users/{userId}/roles', () => {
  const newAdmin = () => person(['ops_admin'])
  const changeOf = (userId: string, roles: Role[]) => ({
    params: { userId },
    body: { roles },
  })

  /** Sends the change, as an admin with or without a code for it. */
  const send = (admin: Person, userId: string, roles: Role[], key?: string) =>
    call('assignRoles', {
      cookie: admin.cookie,
      ...changeOf(userId, roles),
      key,
    })

  /** Verifies for the change, then sends it. */
  async function assign(
    admin: Person,
    userId: string,
    roles: Role[],
    key?: string
  ) {
    await verify(admin, 'ops:role:assign', changeOf(userId, roles))
    return send(admin, userId, roles, key)
  }

  it('sets the roles and writes who changed what', async () => {
    const admin = await newAdmin()
    const target = await person(['customer'])

    const response = await assign(admin, target.id, ['ops_reviewer', 'auditor'])
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      userId: target.id,
      roles: ['ops_reviewer', 'auditor'],
      approvalId: null,
    })
    expect(await rolesOf(t.db, target.id)).toEqual(['ops_reviewer', 'auditor'])

    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'authz.roles.changed'),
          eq(auditLog.entityId, target.id)
        )
      )
    expect(row).toMatchObject({
      actorType: 'operator',
      actorId: admin.id,
      entityType: 'user',
      severity: 'high',
      trigger: 'api',
      requestId: response.headers.get('x-request-id'),
      before: { roles: ['customer'] },
      after: { roles: ['ops_reviewer', 'auditor'] },
    })
    const granted = await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, target.id))
    expect(granted.every((role) => role.grantedBy === admin.id)).toBe(true)
  })

  it('gives the new role its permissions at once', async () => {
    const admin = await newAdmin()
    const target = await person()
    expect((await call('listUsers', { cookie: target.cookie })).status).toBe(
      403
    )

    await assign(admin, target.id, ['auditor'])

    expect((await call('listUsers', { cookie: target.cookie })).status).toBe(
      200
    )
  })

  it('takes a code for one change of one person, and for five minutes', async () => {
    const admin = await newAdmin()
    const [target, other] = [await person(), await person()]
    const refused = async (userId: string, roles: Role[]) => {
      const response = await send(admin, userId, roles)
      expect(response.status).toBe(403)
      expect((await problemOf(response)).code).toBe('STEP_UP_REQUIRED')
    }
    const change = changeOf(target.id, ['auditor'])

    await verify(admin, 'ops:role:assign', change)
    await refused(target.id, ['ops_admin'])
    await refused(other.id, ['auditor'])
    expect((await send(admin, target.id, ['auditor'])).status).toBe(200)
    // It is spent, and the next change needs its own
    await refused(target.id, ['auditor'])
    await refused(target.id, [])

    await verify(admin, 'ops:role:assign', change)
    clock = new Date(clock.getTime() + 300_000)
    await refused(target.id, ['auditor'])
  })

  it('runs a repeated request once', async () => {
    const admin = await newAdmin()
    const target = await person()
    const key = crypto.randomUUID()

    const first = await assign(admin, target.id, ['auditor'], key)
    // The code is spent, and a repeat needs none
    const second = await send(admin, target.id, ['auditor'], key)

    expect(second.status).toBe(200)
    expect(second.headers.get('idempotent-replayed')).toBe('true')
    expect(await second.json()).toEqual(await first.json())
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'authz.roles.changed'),
          eq(auditLog.entityId, target.id)
        )
      )
    expect(rows).toHaveLength(1)
  })

  it('refuses the same key for a different change', async () => {
    const admin = await newAdmin()
    const target = await person()
    const key = crypto.randomUUID()
    await assign(admin, target.id, ['auditor'], key)
    const response = await assign(admin, target.id, ['ops_admin'], key)
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await rolesOf(t.db, target.id)).toEqual(['auditor'])
  })

  it('stops an admin from removing their own admin role', async () => {
    const admin = await newAdmin()
    const response = await assign(admin, admin.id, ['auditor'])
    expect(response.status).toBe(409)
    expect(await problemOf(response)).toMatchObject({
      code: 'ROLE_CHANGE_OWN_ADMIN',
      detail: expect.stringContaining('another admin'),
    })
    expect(await rolesOf(t.db, admin.id)).toEqual(['ops_admin'])
  })

  it('refuses a change from an old page, so a role that was taken away stays away', async () => {
    const [first, second] = [await newAdmin(), await newAdmin()]
    const target = await person(['ops_reviewer'])
    /** The second admin adds a role to the ones their page shows. */
    const add = async (expectedRoles: Role[]) => {
      const change = {
        params: { userId: target.id },
        body: { roles: [...expectedRoles, 'auditor'], expectedRoles },
      }
      await verify(second, 'ops:role:assign', change)
      return call('assignRoles', { cookie: second.cookie, ...change })
    }

    await assign(first, target.id, [])
    const refused = await add(['ops_reviewer'])
    expect(refused.status).toBe(409)
    expect((await problemOf(refused)).code).toBe('STALE_RECORD')
    expect(await rolesOf(t.db, target.id)).toEqual([])

    expect((await add([])).status).toBe(200)
    expect(await rolesOf(t.db, target.id)).toEqual(['auditor'])
  })

  it('looks at the actor again once it is their turn', async () => {
    const first = await newAdmin()
    const second = await newAdmin()
    await verify(second, 'ops:role:assign', changeOf(first.id, []))

    // The first admin's change is under way: it holds the lock and has
    // removed the second admin's role, but has not committed yet
    let settled = false
    const { request: pending } = await withTx(t.db, async (tx) => {
      await lockRoleChanges(tx)
      await setRoles(tx, { userId: second.id, roles: [], grantedBy: first.id })

      // The second admin still passes the check made before the
      // transaction, then waits for the lock
      const request = send(second, first.id, []).finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      // In an object, so the transaction does not wait for the request
      return { request }
    })

    const response = await pending
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect(await rolesOf(t.db, first.id)).toEqual(['ops_admin'])
    expect(await rolesOf(t.db, second.id)).toEqual([])
  })

  it('keeps an admin when two admins remove each other at once', async () => {
    const first = await newAdmin()
    const second = await newAdmin()
    await verify(first, 'ops:role:assign', changeOf(second.id, []))
    await verify(second, 'ops:role:assign', changeOf(first.id, []))

    const responses = await Promise.all([
      send(first, second.id, []),
      send(second, first.id, []),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 403,
    ])
    const left = [
      ...(await rolesOf(t.db, first.id)),
      ...(await rolesOf(t.db, second.id)),
    ]
    expect(left).toEqual(['ops_admin'])
  })

  it('answers 404 for a user that does not exist', async () => {
    const admin = await newAdmin()
    const response = await assign(admin, 'no-such-user', ['auditor'])
    expect(response.status).toBe(404)
    expect((await problemOf(response)).code).toBe('NOT_FOUND')
  })

  it('refuses a role it does not know, and the same role twice', async () => {
    const admin = await newAdmin()
    const target = await person()
    for (const roles of [['root'], ['auditor', 'auditor']]) {
      const response = await call('assignRoles', {
        cookie: admin.cookie,
        params: { userId: target.id },
        body: { roles },
      })
      expect(response.status).toBe(422)
      expect((await problemOf(response)).code).toBe('VALIDATION_FAILED')
    }
  })

  it('checks the permission before it asks anyone to verify', async () => {
    const reviewer = await person(['ops_reviewer'])
    const target = await person()
    // Even with a grant in hand
    await giveGrant(t.db, {
      ...(await sessionOf(testAuth, reviewer)),
      now: clock,
      scope: 'ops:role:assign',
      request: changeOf(target.id, ['ops_admin']),
    })
    const response = await send(reviewer, target.id, ['ops_admin'])
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect(await rolesOf(t.db, target.id)).toEqual([])
  })
})

describe('GET /api/ops/v1/users', () => {
  it('lists users with their roles', async () => {
    // The list holds the first 200 by name, and the tests above make
    // hundreds of people: these two sort first
    const auditor = await person(['auditor'], 'Aa auditor')
    const customer = await person(['customer'], 'Aa customer')
    const response = await call('listUsers', { cookie: auditor.cookie })
    const { users } = (await response.json()) as {
      users: { id: string; roles: Role[]; twoFactorEnabled: boolean }[]
    }
    expect(users.find((user) => user.id === customer.id)).toMatchObject({
      roles: ['customer'],
      twoFactorEnabled: true,
    })
    expect(users.find((user) => user.id === auditor.id)?.roles).toEqual([
      'auditor',
    ])
    // Nothing that should stay on the server
    expect(JSON.stringify(users)).not.toMatch(/password|secret|token/i)
  })
})
