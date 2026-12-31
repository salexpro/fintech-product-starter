import { and, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { APPLICATION_AGGREGATE } from '~domain/onboarding/application'
import { withTx } from '~server/db/client'
import {
  auditLog,
  customers,
  kycApplications,
  mockProviderRecords,
  outboxEvents,
  stateTransitions,
} from '~server/db/schema'
import { APPLICATION_EVENTS } from '~server/onboarding/events'
import { askForResult, openCheck } from '~server/onboarding/checks'
import { onboardingCheckSweeper } from '~server/onboarding/sweeper'
import { ProviderError } from '~server/providers'
import { kycProvider, type KycPort } from '~server/providers/kyc'
import { MOCK_KYC_SESSION_MINUTES } from '~server/providers/kyc/mock'
import { eventIdFor } from '~server/outbox/event-id'
import type { OutboxEvent } from '~server/outbox/handlers'
import { createTestCustomer } from '~test/setup/test-customer'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  ANSWERS,
  onboardingHarness,
  problemOf,
  type Caller,
  type OnboardingHarness,
} from '~test/support/onboarding'

// The customer's side of onboarding, end to end: the routes, the real
// outbox and sweeper, the mock provider and its sandbox check, on a
// clock the test moves.

let t: TestDb
let h: OnboardingHarness

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  h = onboardingHarness(t)
})

afterAll(async () => {
  h.close()
  await t.close()
})

afterEach(() => kycProvider.override(undefined))

const capabilitiesOf = async (caller: Caller) =>
  (
    (await (await h.call('getCapabilities', caller)).json()) as {
      capabilities: Record<string, { allowed: boolean; reason?: string }>
    }
  ).capabilities

const applicationRow = async (id: string) =>
  (
    await t.db.select().from(kycApplications).where(eq(kycApplications.id, id))
  )[0]

const movesOf = async (id: string) =>
  (
    await t.db
      .select()
      .from(stateTransitions)
      .where(
        and(
          eq(stateTransitions.aggregateType, APPLICATION_AGGREGATE),
          eq(stateTransitions.aggregateId, id)
        )
      )
      .orderBy(stateTransitions.id)
  ).map((move) => move.toState)

const eventsOf = (id: string, type: string) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(and(eq(outboxEvents.aggregateId, id), eq(outboxEvents.type, type)))

describe('GET /api/v1/onboarding', () => {
  it('is not started for a new customer', async () => {
    const sam = await h.customer()
    expect(await h.view(sam)).toEqual({
      status: 'not_started',
      application: null,
      timeline: [],
    })
  })

  it('is approved for a customer verified without an application', async () => {
    const caller = await h.person()
    await createTestCustomer(t, { userId: caller.userId, verified: true })
    expect(await h.view(caller)).toMatchObject({
      status: 'approved',
      application: null,
    })
  })

  it('answers 403 CUSTOMER_REQUIRED to staff', async () => {
    const staff = await h.person(['ops_reviewer'])
    const response = await h.call('getOnboarding', staff)
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('CUSTOMER_REQUIRED')
  })
})

describe('approve, end to end', () => {
  it('moves from a draft to verified, and what the customer may do flips with it', async () => {
    const sam = await h.customer()

    // A draft: saved, nothing sent
    const draft = await h.call('saveOnboardingDraft', sam, { body: ANSWERS })
    expect(draft.status).toBe(200)
    const saved = await draft.json()
    expect(saved).toMatchObject({
      status: 'in_progress',
      application: {
        state: 'draft',
        answers: { ...ANSWERS, expectedActivity: null },
      },
    })
    expect(
      await eventsOf(saved.application.id, APPLICATION_EVENTS.submitted)
    ).toEqual([])

    // Sent: the answer is "being checked", never an outcome
    const sent = await h.call('submitOnboarding', sam, { body: ANSWERS })
    expect(sent.status).toBe(200)
    expect(await sent.json()).toMatchObject({
      status: 'being_checked',
      application: { state: 'submitted', checkUrl: null },
    })
    expect((await capabilitiesOf(sam)).deposit).toEqual({
      allowed: false,
      reason: 'IDENTITY_NOT_VERIFIED',
    })

    // The handler opens the check, which now waits for the person
    await h.work()
    const opened = await h.view(sam)
    expect(opened).toMatchObject({
      status: 'in_progress',
      application: { state: 'hosted_check' },
    })
    expect(opened.application?.checkUrl).toMatch(
      /^\/app\/onboarding\/check\/mock_kyc_/
    )

    // They finish it in the sandbox, and the provider takes a moment
    const pick = await h.pick(sam, 'approve')
    expect(pick.status).toBe(200)
    expect(await pick.json()).toMatchObject({
      phase: 'picked',
      outcome: 'approve',
    })
    const checking = await h.until(sam, 'being_checked')
    expect(checking.application?.state).toBe('checking')
    expect((await capabilitiesOf(sam)).deposit.allowed).toBe(false)

    const approved = await h.until(sam, 'approved')
    expect(approved.application).toMatchObject({
      state: 'approved',
      checkUrl: null,
      declineReason: null,
    })
    expect(await capabilitiesOf(sam)).toMatchObject({
      deposit: { allowed: true },
      trade: { allowed: true },
      convert: { allowed: true },
    })

    // The state and the verification are one change
    const [customer] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.id, sam.customer.id))
    const row = await applicationRow(approved.application!.id)
    expect(customer.verifiedAt).toEqual(row.decidedAt)
    const verified = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'customers.customer.verified'),
          eq(auditLog.entityId, sam.customer.id)
        )
      )
    expect(verified).toHaveLength(1)
    expect(verified[0]).toMatchObject({
      actorType: 'system',
      trigger: 'system',
    })

    expect(await movesOf(row.id)).toEqual([
      'draft',
      'submitted',
      'hosted_check',
      'checking',
      'approved',
    ])
    expect(approved.timeline.map((entry) => [entry.title, entry.tone])).toEqual(
      [
        ['Application started', 'done'],
        ['Answers sent', 'done'],
        ['Identity check opened', 'done'],
        ['Identity check finished', 'done'],
        ['Identity verified', 'done'],
      ]
    )

    // Verified now, so there is nothing more to send
    const again = await h.call('saveOnboardingDraft', sam, { body: ANSWERS })
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('ONBOARDING_ALREADY_VERIFIED')
  })

  it('reads the result in one step when it is ready by the first poll', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    await h.pick(sam, 'approve')
    // Nobody polled while the provider decided
    h.advance(3600)
    await h.work()
    await h.work()
    const view = await h.view(sam)
    expect(view.status).toBe('approved')
    expect(await movesOf(view.application!.id)).toEqual([
      'draft',
      'submitted',
      'hosted_check',
      'approved',
    ])
  })
  it('answers "verified already" to a write that waited for the approval', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    await h.pick(sam, 'approve')
    await h.until(sam, 'approved')
    // As a save that read the customer just before the approval
    // committed, and the open application just after
    await t.db
      .update(customers)
      .set({ verifiedAt: null })
      .where(eq(customers.id, sam.customer.id))
    const save = await h.call('saveOnboardingDraft', sam, { body: ANSWERS })
    expect(save.status).toBe(409)
    expect((await problemOf(save)).code).toBe('ONBOARDING_ALREADY_VERIFIED')
  })
})

describe('someone who says they are politically exposed', () => {
  const EXPOSED = { ...ANSWERS, politicallyExposed: true }

  it('is passed to a reviewer after a check that passed, and verified by them alone', async () => {
    const sam = await h.customer()
    await h.submit(sam, EXPOSED)
    await h.pick(sam, 'approve')
    const view = await h.until(sam, 'with_reviewer')
    const { id } = view.application!
    const row = await applicationRow(id)
    expect(row).toMatchObject({ state: 'in_review', nextAttemptAt: null })
    expect((await capabilitiesOf(sam)).deposit.allowed).toBe(false)

    const riley = await h.person(['ops_reviewer'])
    const params = { applicationId: id }
    const { timeline } = await (
      await h.call('getKycApplication', riley, { params })
    ).json()
    expect(timeline.at(-1)).toMatchObject({
      to: 'in_review',
      reason: 'DECLARED_EXPOSED',
      actor: { type: 'system' },
    })
    // The customer reads what anybody with a reviewer reads
    expect(view.timeline.at(-1)).toMatchObject({
      title: 'Passed to a reviewer',
      description: 'A member of our team is deciding.',
    })
    expect(JSON.stringify(view)).not.toContain('DECLARED_EXPOSED')

    const approved = await h.call('decideKycApplication', riley, {
      params,
      body: { decision: 'approve', expectedVersion: row.version },
    })
    expect(approved.status).toBe(200)
    expect((await h.view(sam)).status).toBe('approved')
    expect((await capabilitiesOf(sam)).deposit.allowed).toBe(true)
  })

  it('is asked for more as anybody is, and then goes to a reviewer', async () => {
    const sam = await h.customer()
    await h.submit(sam, EXPOSED)
    await h.pick(sam, 'request_info')
    await h.until(sam, 'more_needed')
    await h.submit(sam, { ...EXPOSED, expectedActivity: 'under_1000' })
    await h.pick(sam, 'approve')
    const { application } = await h.until(sam, 'with_reviewer')
    expect(application?.state).toBe('in_review')
  })

  it('goes to a reviewer as well when they take it back in a later sending', async () => {
    const sam = await h.customer()
    await h.submit(sam, EXPOSED)
    await h.pick(sam, 'request_info')
    await h.until(sam, 'more_needed')
    await h.submit(sam, { ...ANSWERS, expectedActivity: 'under_1000' })
    await h.pick(sam, 'approve')
    const { application } = await h.until(sam, 'with_reviewer')
    expect(application?.state).toBe('in_review')
  })

  it('and when they take it back in a new application', async () => {
    const sam = await h.customer()
    await h.submit(sam, EXPOSED)
    await h.pick(sam, 'decline_retry')
    await h.until(sam, 'declined_can_retry')
    await h.submit(sam)
    await h.pick(sam, 'approve')
    await h.until(sam, 'with_reviewer')
    expect((await capabilitiesOf(sam)).deposit.allowed).toBe(false)
  })

  it('goes to a reviewer when the version before took the answers', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam, EXPOSED)
    // It does not know the column, and leaves its default
    await t.db
      .update(kycApplications)
      .set({ declaredExposed: false })
      .where(eq(kycApplications.id, application!.id))
    await h.pick(sam, 'approve')
    await h.until(sam, 'with_reviewer')
    expect((await capabilitiesOf(sam)).deposit.allowed).toBe(false)
  })

  it.each([
    ['decline_retry', 'declined_can_retry'],
    ['decline_final', 'declined_final'],
    ['expire', 'expired'],
  ] as const)('ends as anybody does after %s', async (outcome, status) => {
    const sam = await h.customer()
    await h.submit(sam, EXPOSED)
    await h.pick(sam, outcome)
    await h.until(sam, status)
  })
})

describe('one more thing is needed', () => {
  it('asks for it, refuses a send without it, and checks again once it is there', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    const firstCheck = (await h.view(sam)).application!.checkUrl
    await h.pick(sam, 'request_info')

    const asked = await h.until(sam, 'more_needed')
    expect(asked.application).toMatchObject({
      state: 'needs_info',
      requestedInfo: 'expected_activity',
      checkUrl: null,
    })
    expect(asked.timeline.at(-1)).toMatchObject({
      title: 'One more answer asked for',
      tone: 'attention',
    })

    // Sent again without the answer: refused, with the field named
    const without = await h.call('submitOnboarding', sam, { body: ANSWERS })
    expect(without.status).toBe(422)
    const problem = await problemOf(without)
    expect(problem.code).toBe('ONBOARDING_INFO_MISSING')
    expect(problem.errors).toEqual([
      { path: 'expectedActivity', message: 'Choose an amount' },
    ])

    // Saved first, then sent: the answers can change in this state
    const withAnswer = { ...ANSWERS, expectedActivity: 'under_1000' }
    const saved = await h.call('saveOnboardingDraft', sam, { body: withAnswer })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({
      status: 'more_needed',
      application: { answers: { expectedActivity: 'under_1000' } },
    })

    const resent = await h.submit(sam, withAnswer)
    expect(resent.application?.state).toBe('hosted_check')
    // A new check for the second sending
    expect(resent.application?.checkUrl).not.toBe(firstCheck)
    const row = await applicationRow(resent.application!.id)
    expect(row).toMatchObject({ submissions: 2, requestedInfo: null })

    await h.pick(sam, 'approve')
    await h.until(sam, 'approved')
    expect(await movesOf(row.id)).toEqual([
      'draft',
      'submitted',
      'hosted_check',
      'checking',
      'needs_info',
      'submitted',
      'hosted_check',
      'checking',
      'approved',
    ])
  })
})

describe('a draft', () => {
  const partial = { residenceCountry: 'PT', politicallyExposed: false }

  it('is saved with only some of the answers, and sent only once it has them all', async () => {
    const sam = await h.customer()
    const saved = await h.call('saveOnboardingDraft', sam, { body: partial })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({
      status: 'in_progress',
      application: {
        state: 'draft',
        answers: {
          residenceCountry: 'PT',
          employmentStatus: null,
          sourceOfFunds: null,
          politicallyExposed: false,
          expectedActivity: null,
        },
      },
    })

    // Sent as it is: every answer still missing is named
    const sent = await h.call('submitOnboarding', sam, { body: partial })
    expect(sent.status).toBe(422)
    const problem = await problemOf(sent)
    expect(problem.code).toBe('VALIDATION_FAILED')
    expect(problem.errors?.map((error) => error.path).sort()).toEqual([
      'employmentStatus',
      'sourceOfFunds',
    ])

    const complete = await h.call('submitOnboarding', sam, { body: ANSWERS })
    expect(complete.status).toBe(200)
    expect((await complete.json()).application.state).toBe('submitted')
  })

  it('keeps every answer once the application was sent', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    await h.pick(sam, 'request_info')
    await h.until(sam, 'more_needed')

    const save = await h.call('saveOnboardingDraft', sam, { body: partial })
    expect(save.status).toBe(422)
    const problem = await problemOf(save)
    expect(problem.code).toBe('VALIDATION_FAILED')
    expect(problem.errors?.map((error) => error.path).sort()).toEqual([
      'employmentStatus',
      'sourceOfFunds',
    ])
    expect((await h.view(sam)).application?.answers).toMatchObject(ANSWERS)
  })

  it('is the only state the database lets go without an answer', async () => {
    const sam = await h.customer()
    await h.call('saveOnboardingDraft', sam, { body: partial })
    const [row] = await t.db
      .select()
      .from(kycApplications)
      .where(eq(kycApplications.customerId, sam.customer.id))
    const error = await pgError(
      t.db
        .update(kycApplications)
        .set({ state: 'submitted' })
        .where(eq(kycApplications.id, row.id))
    )
    expect(error).toMatchObject({
      code: '23514',
      constraint: 'kyc_applications_sent_answers_check',
    })
  })
})

describe('declined', () => {
  it('with another try: says why, and takes a new application', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    await h.pick(sam, 'decline_retry')
    const declined = await h.until(sam, 'declined_can_retry')
    expect(declined.application).toMatchObject({
      state: 'rejected',
      declineReason: 'DOCUMENT_UNREADABLE',
    })
    const first = declined.application!.id
    expect(await applicationRow(first)).toMatchObject({
      outcomeReason: 'DOCUMENT_UNREADABLE',
      retryAllowed: true,
    })
    expect((await capabilitiesOf(sam)).deposit.allowed).toBe(false)

    const again = await h.call('saveOnboardingDraft', sam, { body: ANSWERS })
    expect(again.status).toBe(200)
    const restarted = await again.json()
    expect(restarted).toMatchObject({
      status: 'in_progress',
      application: { state: 'draft' },
    })
    expect(restarted.application.id).not.toBe(first)
    // The timeline is of the new application only
    expect(restarted.timeline).toHaveLength(1)
  })

  it('for good: tells the person nothing of the reason, and takes no new application', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    await h.pick(sam, 'decline_final')
    const declined = await h.until(sam, 'declined_final')
    expect(declined.application).toMatchObject({
      state: 'rejected',
      declineReason: null,
    })
    // The reason and the provider's reference stay inside
    const row = await applicationRow(declined.application!.id)
    expect(row.outcomeReason).toBe('OUTSIDE_RISK_POLICY')
    const text = JSON.stringify(declined)
    expect(text).not.toContain('OUTSIDE_RISK_POLICY')
    expect(text).not.toContain(row.providerReference!)

    for (const operationId of ['saveOnboardingDraft', 'submitOnboarding']) {
      const response = await h.call(operationId, sam, { body: ANSWERS })
      expect(response.status, operationId).toBe(409)
      expect((await problemOf(response)).code).toBe('ONBOARDING_CLOSED')
    }
  })
})

describe('expired', () => {
  it('when the person lets the check run out, and a new application may follow', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    await h.pick(sam, 'expire')
    const expired = await h.until(sam, 'expired')
    const row = await applicationRow(expired.application!.id)
    expect(row).toMatchObject({
      state: 'expired',
      outcomeReason: 'CHECK_EXPIRED',
      nextAttemptAt: null,
    })
    // Nobody finished the check, so it never reads as finished
    expect(await movesOf(row.id)).toEqual([
      'draft',
      'submitted',
      'hosted_check',
      'expired',
    ])
    expect(expired.timeline.map((entry) => entry.title)).not.toContain(
      'Identity check finished'
    )
    const again = await h.call('submitOnboarding', sam, { body: ANSWERS })
    expect(again.status).toBe(200)
    expect((await again.json()).application.id).not.toBe(row.id)
  })

  it('when nobody finishes the check before the provider closes it', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    h.advance(MOCK_KYC_SESSION_MINUTES * 60)
    const expired = await h.until(sam, 'expired')
    expect(expired.timeline.at(-1)).toMatchObject({
      title: 'Check ran out of time',
      tone: 'failed',
    })
  })
})

describe('one open application per customer', () => {
  it('holds when several starts arrive at the same moment', async () => {
    const sam = await h.customer()
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        h.call(index % 2 ? 'saveOnboardingDraft' : 'submitOnboarding', sam, {
          body: ANSWERS,
        })
      )
    )
    // Every start either lands on the one application or is told it is
    // being checked already
    for (const response of responses) {
      if (response.status === 409) {
        expect((await problemOf(response)).code).toBe('ONBOARDING_LOCKED')
      } else {
        expect(response.status).toBe(200)
      }
    }
    const rows = await t.db
      .select()
      .from(kycApplications)
      .where(eq(kycApplications.customerId, sam.customer.id))
    expect(rows).toHaveLength(1)
    expect(await movesOf(rows[0].id)).toEqual(['draft', 'submitted'])
  })

  it('is also what the database says', async () => {
    const sam = await h.customer()
    await h.call('saveOnboardingDraft', sam, { body: ANSWERS })
    const error = await pgError(
      t.db.insert(kycApplications).values({
        customerId: sam.customer.id,
        residenceCountry: 'PT',
        employmentStatus: 'employed',
        sourceOfFunds: 'salary',
        politicallyExposed: false,
      })
    )
    expect(error).toMatchObject({
      code: '23505',
      constraint: 'kyc_applications_one_open',
    })
  })
})

describe('a send that is repeated', () => {
  it('runs once under one key, and its answer is replayed', async () => {
    const sam = await h.customer()
    const key = crypto.randomUUID()
    const first = await h.call('submitOnboarding', sam, { body: ANSWERS, key })
    const second = await h.call('submitOnboarding', sam, { body: ANSWERS, key })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(second.headers.get('idempotent-replayed')).toBe('true')
    const body = await first.json()
    expect(await second.json()).toEqual(body)

    const id = body.application.id
    expect(await eventsOf(id, APPLICATION_EVENTS.submitted)).toHaveLength(1)
    expect(await movesOf(id)).toEqual(['draft', 'submitted'])
    expect(await applicationRow(id)).toMatchObject({ submissions: 1 })
  })

  it('is refused once the application it made was declined', async () => {
    const sam = await h.customer()
    const key = crypto.randomUUID()
    await h.call('submitOnboarding', sam, { body: ANSWERS, key })
    await h.work()
    await h.pick(sam, 'decline_retry')
    await h.until(sam, 'declined_can_retry')

    const replay = await h.call('submitOnboarding', sam, { body: ANSWERS, key })
    expect(replay.status).toBe(409)
    expect((await problemOf(replay)).code).toBe('IDEMPOTENCY_RESOURCE_CLOSED')
  })

  it('with a new key while the first is being checked is told so', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    for (const operationId of ['saveOnboardingDraft', 'submitOnboarding']) {
      const response = await h.call(operationId, sam, { body: ANSWERS })
      expect(response.status, operationId).toBe(409)
      expect((await problemOf(response)).code).toBe('ONBOARDING_LOCKED')
    }
  })
})

describe('the sandbox check', () => {
  it("is not there for someone else's application", async () => {
    const sam = await h.customer()
    await h.submit(sam)
    const reference = (await h.view(sam))
      .application!.checkUrl!.split('/')
      .at(-1)!
    const other = await h.customer()
    const response = await h.call('chooseSandboxOutcome', other, {
      params: { reference },
      body: { outcome: 'approve' },
    })
    expect(response.status).toBe(404)
    expect((await problemOf(response)).code).toBe('NOT_FOUND')
  })

  it('keeps the first pick and refuses a second', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    expect((await h.pick(sam, 'approve')).status).toBe(200)
    const second = await h.pick(sam, 'decline_final')
    expect(second.status).toBe(409)
    expect((await problemOf(second)).code).toBe('KYC_CHECK_NOT_OPEN')
    await h.until(sam, 'approved')
  })

  it('has the application asked about the pick by the first run, and not at the next turn of the sweep', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    const id = application!.id
    const before = await applicationRow(id)
    await h.pick(sam, 'approve')

    // The pick queued the question itself, under the key the sweeper
    // would have used for that attempt
    const attempt = before.attempt + 1
    expect(await eventsOf(id, APPLICATION_EVENTS.checkDue)).toEqual([
      expect.objectContaining({
        eventId: eventIdFor({
          aggregateType: APPLICATION_AGGREGATE,
          aggregateId: id,
          type: APPLICATION_EVENTS.checkDue,
          key: `${before.submissions}:hosted_check:${attempt}`,
        }),
        payload: { submission: before.submissions, attempt },
        status: 'pending',
      }),
    ])

    // One run, as the kick starts it, with no time passing: the page no
    // longer offers to finish a finished check
    await h.work()
    const view = await h.view(sam)
    expect(view.application?.state).toBe('checking')
    expect(view.application?.checkUrl).toBeNull()
    expect(application!.id).toBe(view.application!.id)
    // And the sweep did not ask a second time
    expect(await eventsOf(id, APPLICATION_EVENTS.checkDue)).toEqual([
      expect.objectContaining({ status: 'done' }),
    ])
    await h.until(sam, 'approved')
  })

  it('records who picked what', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    await h.pick(sam, 'refer')
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'onboarding.sandbox.outcome_chosen'),
          eq(auditLog.entityId, application!.id)
        )
      )
    expect(row).toMatchObject({ actorType: 'user', actorId: sam.userId })
    expect(row.after).toEqual({ outcome: 'refer' })
  })
})

describe('the background work', () => {
  /** The outbox event of a submission, as its handler is handed it. */
  async function submittedEvent(id: string): Promise<OutboxEvent> {
    const [row] = await eventsOf(id, APPLICATION_EVENTS.submitted)
    return { ...row, attempt: 1 }
  }

  it('does nothing with an event that is delivered again', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    const id = application!.id
    const before = await applicationRow(id)

    const event = await submittedEvent(id)
    await withTx(t.db, (tx) => openCheck(tx, event))
    await withTx(t.db, (tx) =>
      askForResult(tx, {
        ...event,
        type: APPLICATION_EVENTS.checkDue,
        // An event of an earlier sending
        payload: { submission: 0, attempt: 1 },
      })
    )
    expect(await applicationRow(id)).toEqual(before)
  })

  it('opens one check per sending, even when the step runs again under another event', async () => {
    const sam = await h.customer()
    const sent = await (
      await h.call('submitOnboarding', sam, { body: ANSWERS })
    ).json()
    const id = sent.application.id
    const event = await submittedEvent(id)

    // The provider opens the check, and the handler's transaction is
    // lost before it commits, as in a crash
    await t.db
      .transaction(async (tx) => {
        await openCheck(tx, event)
        throw new Error('crashed after the call')
      })
      .catch(() => {})
    expect((await applicationRow(id)).state).toBe('submitted')

    // The step runs again under a fresh event, as a requeue would
    await withTx(t.db, (tx) =>
      openCheck(tx, { ...event, eventId: crypto.randomUUID() })
    )
    const sessions = await t.db
      .select()
      .from(mockProviderRecords)
      .where(
        and(
          eq(mockProviderRecords.kind, 'kyc'),
          sql`${mockProviderRecords.data}->>'applicationId' = ${id}`
        )
      )
    expect(sessions).toHaveLength(1)
    expect(sessions[0].idempotencyKey).toBe(`kyc-session:${id}:1`)
    expect(await applicationRow(id)).toMatchObject({
      state: 'hosted_check',
      providerReference: sessions[0].reference,
    })
  })

  it('asks the provider again when it fails for now, and gives up when it says no', async () => {
    const failing = (retryable: boolean): KycPort => ({
      createSession: () =>
        Promise.reject(
          new ProviderError({
            code: retryable ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REJECTED',
            retryable,
            provider: 'kyc',
          })
        ),
      getResult: () => Promise.reject(new Error('not called')),
    })

    const sam = await h.customer()
    kycProvider.override(failing(true))
    const sent = await (
      await h.call('submitOnboarding', sam, { body: ANSWERS })
    ).json()
    await h.work()
    const [event] = await eventsOf(
      sent.application.id,
      APPLICATION_EVENTS.submitted
    )
    expect(event).toMatchObject({ status: 'pending', attempts: 1 })
    expect((await h.view(sam)).application?.state).toBe('submitted')

    kycProvider.override(failing(false))
    // Past the wait before the next attempt
    await t.db.execute(
      sql`UPDATE outbox_events SET next_attempt_at = now() WHERE id = ${event.id}`
    )
    await h.work()
    const closed = await h.view(sam)
    expect(closed.status).toBe('expired')
    expect(await applicationRow(sent.application.id)).toMatchObject({
      outcomeReason: 'PROVIDER_REJECTED',
    })
  })

  /** The last move of an application, as the transitions log has it. */
  const lastMoveOf = async (id: string) =>
    (
      await t.db
        .select()
        .from(stateTransitions)
        .where(
          and(
            eq(stateTransitions.aggregateType, APPLICATION_AGGREGATE),
            eq(stateTransitions.aggregateId, id)
          )
        )
        .orderBy(stateTransitions.id)
    ).at(-1)!

  it.each([
    'The image of the document is too blurry to read (code 7)',
    'FACE_MISMATCH_V2',
  ])(
    'stores a decline reason it does not know under a code of its own, with the words for staff (%s)',
    async (given) => {
      // A scripted provider: a real session, then a decline in its own words
      const mock = kycProvider.get()
      kycProvider.override({
        createSession: (input) => mock.createSession(input),
        getResult: async () => ({
          status: 'rejected',
          reason: given,
          retryAllowed: true,
        }),
      })
      const sam = await h.customer()
      await h.submit(sam)
      const declined = await h.until(sam, 'declined_can_retry')
      const id = declined.application!.id

      expect(await applicationRow(id)).toMatchObject({
        state: 'rejected',
        outcomeReason: 'PROVIDER_REJECTED',
        retryAllowed: true,
      })
      expect(await lastMoveOf(id)).toMatchObject({
        toState: 'rejected',
        reason: 'PROVIDER_REJECTED',
        detail: { providerReason: given },
      })
      // The customer hears nothing of it
      expect(declined.application?.declineReason).toBeNull()
      expect(JSON.stringify(declined)).not.toContain(given)
    }
  )

  it('keeps a decline reason the product knows as it is', async () => {
    const mock = kycProvider.get()
    kycProvider.override({
      createSession: (input) => mock.createSession(input),
      getResult: async () => ({
        status: 'rejected',
        reason: 'DETAILS_DO_NOT_MATCH',
        retryAllowed: true,
      }),
    })
    const sam = await h.customer()
    await h.submit(sam)
    const declined = await h.until(sam, 'declined_can_retry')
    expect(declined.application?.declineReason).toBe('DETAILS_DO_NOT_MATCH')
    const move = await lastMoveOf(declined.application!.id)
    expect(move.reason).toBe('DETAILS_DO_NOT_MATCH')
    expect(move.detail).not.toHaveProperty('providerReason')
  })

  it('stores a failure code it does not know under a code of its own, with the code for staff', async () => {
    kycProvider.override({
      createSession: () =>
        Promise.reject(
          new ProviderError({
            code: 'VENDOR_ACCOUNT_SUSPENDED',
            retryable: false,
            provider: 'kyc',
            message: 'The account of this workspace is suspended',
          })
        ),
      getResult: () => Promise.reject(new Error('not called')),
    })
    const sam = await h.customer()
    const sent = await (
      await h.call('submitOnboarding', sam, { body: ANSWERS })
    ).json()
    await h.work()
    const id = sent.application.id
    expect(await applicationRow(id)).toMatchObject({
      state: 'expired',
      outcomeReason: 'PROVIDER_REJECTED',
    })
    expect(await lastMoveOf(id)).toMatchObject({
      toState: 'expired',
      reason: 'PROVIDER_REJECTED',
      detail: { providerReason: 'VENDOR_ACCOUNT_SUSPENDED' },
    })
  })

  it('passes a request for more that the product cannot ask to a reviewer, with the request for staff', async () => {
    // A scripted provider asks for something the form has no question for
    const mock = kycProvider.get()
    kycProvider.override({
      createSession: (input) => mock.createSession(input),
      getResult: async () => ({
        status: 'needs_info',
        request: 'proof_of_address' as never,
      }),
    })
    const sam = await h.customer()
    await h.submit(sam)
    const passed = await h.until(sam, 'with_reviewer')
    const id = passed.application!.id

    expect(await applicationRow(id)).toMatchObject({
      state: 'in_review',
      requestedInfo: null,
      nextAttemptAt: null,
    })
    expect(await lastMoveOf(id)).toMatchObject({
      toState: 'in_review',
      reason: 'INFO_REQUEST_UNKNOWN',
      detail: { providerReason: 'proof_of_address' },
    })
    // Nothing is left waiting behind it
    for (const event of await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, id))) {
      expect(event.status).toBe('done')
    }
    expect(JSON.stringify(passed)).not.toContain('proof_of_address')
  })

  it('claims only due checks, pushes each one on and queues one question per poll', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    const id = application!.id
    const sweep = () =>
      onboardingCheckSweeper.run(t.db, { now: h.now(), budgetMs: 5_000 })

    // Not due yet: the first poll is a few seconds after the check opened
    const polls = () => eventsOf(id, APPLICATION_EVENTS.checkDue)
    await sweep()
    expect(await polls()).toHaveLength(0)

    h.advance(5)
    await sweep()
    const row = await applicationRow(id)
    expect(row.attempt).toBe(1)
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(h.now().getTime())
    expect(await polls()).toHaveLength(1)
    // Swept again at once: nothing is due
    await sweep()
    expect(await polls()).toHaveLength(1)
  })
})

it('writes the sending in the audit log, without the answers', async () => {
  const sam = await h.customer()
  const response = await h.call('submitOnboarding', sam, { body: ANSWERS })
  const { application } = await response.json()
  const rows = await t.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, application.id))
    .orderBy(auditLog.id)
  expect(rows.map((row) => row.action)).toEqual([
    'onboarding.application.started',
    'onboarding.application.submitted',
  ])
  for (const row of rows) {
    expect(row).toMatchObject({ actorType: 'user', actorId: sam.userId })
    expect(JSON.stringify(row.after)).not.toContain('salary')
  }
})
