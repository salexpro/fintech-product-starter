import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { UNTOUCHED_DEADLINE_MS } from '~domain/business/application'
import { setRoles } from '~server/authz/roles'
import { countBusinessReviews } from '~server/business/review'
import { customerOfUser } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import {
  auditLog,
  kybApplications,
  outboxEvents,
  stateTransitions,
} from '~server/db/schema'
import {
  auditRowNotAboutViewer,
  eventNotAboutViewer,
} from '~server/ops/own-records'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  businessSteps,
  DETAILS,
  detailsWith,
  type BusinessSteps,
} from '~test/support/business'
import {
  onboardingHarness,
  problemOf,
  type Caller,
  type OnboardingHarness,
} from '~test/support/onboarding'

// The routes staff use for business applications: the queue, one
// application with what the checks found, and the decision.

let t: TestDb
let h: OnboardingHarness
let b: BusinessSteps
let riley: Caller

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  h = onboardingHarness(t)
  b = businessSteps(t, h)
  riley = await h.person(['ops_reviewer'])
})
afterAll(async () => {
  h.close()
  await t.close()
})

const verifiedAtOf = async (caller: Caller) =>
  (await customerOfUser(t.db, caller.userId))!.verifiedAt
const queueOf = async (caller: Caller, query?: Record<string, string>) => {
  const response = await h.call('listKybApplications', caller, { query })
  expect(response.status).toBe(200)
  return (await response.json()) as {
    applications: {
      id: string
      legalName: string | null
      applicant: { name: string | null }
    }[]
    nextCursor: string | null
  }
}
const approve = { decision: 'approve' }

describe('the queue', () => {
  it('lists what waits, the longest waiting first, a page at a time', async () => {
    const first = await b.toReview(await h.customer())
    const second = await b.toReview(await h.customer())
    const draft = await h.customer()
    await h.call('saveBusinessDraft', draft, { body: DETAILS })

    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page = await queueOf(riley, {
        limit: '1',
        ...(cursor ? { cursor } : {}),
      })
      seen.push(...page.applications.map(({ id }) => id))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual([first.id, second.id])

    // Each with who applied, and a draft without what is not sent yet
    const [waiting] = (await queueOf(riley)).applications
    expect(waiting).toMatchObject({
      legalName: 'Example Bakery Lda',
      applicant: { name: expect.stringMatching(/^User /) },
    })
    expect((await queueOf(riley, { state: 'draft' })).applications).toEqual([
      expect.objectContaining({
        legalName: null,
        applicant: expect.objectContaining({ name: `User ${draft.userId}` }),
      }),
    ])
    const wrong = await h.call('listKybApplications', riley, {
      query: { cursor: 'nonsense' },
    })
    expect(wrong.status).toBe(422)
  })

  it('and its decision are for the roles that hold them', async () => {
    const { id } = await b.toReview(await h.customer())
    const [avery, dana] = [
      await h.person(['auditor']),
      await h.person(['customer']),
    ]
    expect((await b.detail(avery, id)).actions.approve).toMatchObject({
      reason: 'KYB_DECIDE_NOT_PERMITTED',
    })
    expect((await b.decide(avery, id, approve)).status).toBe(403)
    expect((await h.call('listKybApplications', dana)).status).toBe(403)
  })
})

describe('the applicant who is also staff', () => {
  it('does not find their own application anywhere in the console', async () => {
    const own = await h.customer()
    const { id } = await b.toReview(own)
    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: own.userId,
        roles: ['customer', 'ops_admin'],
        grantedBy: 'test',
      })
    )
    const both: Caller = { userId: own.userId, headers: own.headers }

    expect((await queueOf(both, { state: 'all', id })).applications).toEqual([])
    const read = await h.call('getKybApplication', both, {
      params: { applicationId: id },
    })
    expect(read.status).toBe(404)
    // Also with an old copy: nothing says the application is there
    for (const body of [approve, { ...approve, expectedVersion: 1 }]) {
      const refused = await b.decide(both, id, body)
      expect(refused.status).toBe(404)
      expect((await problemOf(refused)).code).toBe('NOT_FOUND')
    }
    expect((await b.row(id)).state).toBe('in_review')
    expect(await verifiedAtOf(own)).toBeNull()
    const attempts = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, id),
          eq(auditLog.action, 'business.application.decision_refused')
        )
      )
    expect(attempts).toHaveLength(2)
    expect(attempts[0].after).toEqual({ reason: 'KYB_OWN_APPLICATION' })

    // Nor in the counts, the audit log or the outbox
    const others = await countBusinessReviews(t.db, riley.userId)
    const mine = await countBusinessReviews(t.db, own.userId)
    expect(mine.waiting).toBe(others.waiting - 1)
    const rowsFor = async (viewerId: string) => [
      (
        await t.db
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(
            and(eq(auditLog.entityId, id), auditRowNotAboutViewer(viewerId))
          )
      ).length,
      (
        await t.db
          .select({ id: outboxEvents.id })
          .from(outboxEvents)
          .where(
            and(eq(outboxEvents.aggregateId, id), eventNotAboutViewer(viewerId))
          )
      ).length,
    ]
    expect(await rowsFor(own.userId)).toEqual([0, 0])
    expect(Math.min(...(await rowsFor(riley.userId)))).toBeGreaterThan(0)

    // Someone else decides it
    expect((await b.decide(riley, id, approve)).status).toBe(200)
    expect(await verifiedAtOf(own)).not.toBeNull()
  })
})

describe('a decision', () => {
  it('answers with the id, the state and the version, and no name', async () => {
    const { id } = await b.toReview(await h.customer())
    const response = await b.decide(riley, id, approve)
    expect(await response.json()).toEqual({
      id,
      state: 'approved',
      version: expect.any(Number),
    })
  })

  it('refuses an old copy and a second decision', async () => {
    const dana = await h.customer()
    const { id, version } = await b.toReview(dana)
    const stale = await b.decide(riley, id, {
      ...approve,
      expectedVersion: version - 1,
    })
    expect(stale.status).toBe(409)
    expect((await problemOf(stale)).code).toBe('STALE_RECORD')
    expect(await verifiedAtOf(dana)).toBeNull()

    await b.decide(riley, id, {
      decision: 'reject',
      reason: 'OUTSIDE_RISK_POLICY',
    })
    const late = await b.decide(riley, id, approve)
    expect((await problemOf(late)).code).toBe('KYB_APPLICATION_NOT_IN_REVIEW')
    expect(await verifiedAtOf(dana)).toBeNull()
  })

  it('is made once when two reviewers press at the same moment', async () => {
    const morgan = await h.person(['ops_admin'])
    const { id, version } = await b.toReview(await h.customer())
    const answers = await Promise.all([
      b.decide(riley, id, { ...approve, expectedVersion: version }),
      b.decide(morgan, id, {
        decision: 'reject',
        reason: 'SUSPECTED_FRAUD',
        expectedVersion: version,
      }),
    ])
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409])
  })

  it('sees a role that was taken away while it waited for the lock', async () => {
    const casey = await h.person(['ops_reviewer'])
    const dana = await h.customer()
    const { id, version } = await b.toReview(dana)
    let waiting: Promise<Response>
    await withTx(t.db, async (tx) => {
      await tx
        .select()
        .from(kybApplications)
        .where(eq(kybApplications.id, id))
        .for('update')
      waiting = b.decide(casey, id, { ...approve, expectedVersion: version })
      // The request has passed its permission check and waits here
      await new Promise((resolve) => setTimeout(resolve, 300))
      await setRoles(tx, {
        userId: casey.userId,
        roles: [],
        grantedBy: 'test',
      })
    })
    expect((await waiting!).status).toBe(403)
    expect(await verifiedAtOf(dana)).toBeNull()
  })

  it('cannot approve while a check failed, of a person or of the company', async () => {
    for (const details of [
      detailsWith('viktor_dane'),
      { ...DETAILS, company: 'example_studio' as const },
    ]) {
      const dana = await h.customer()
      const { id } = await b.toReview(dana, details)
      expect((await b.detail(riley, id)).actions.approve).toMatchObject({
        reason: 'KYB_CHECK_FAILED',
      })
      const refused = await b.decide(riley, id, {
        ...approve,
        reason: 'RISK_ACCEPTED',
      })
      expect(refused.status).toBe(409)
      expect((await problemOf(refused)).code).toBe('KYB_CHECK_FAILED')
      expect(await verifiedAtOf(dana)).toBeNull()
    }
  })

  it('asks why when something was referred or flagged, and keeps the reason', async () => {
    const { id } = await b.toReview(
      await h.customer(),
      detailsWith('otto_lind')
    )
    expect((await b.detail(riley, id)).approvalNeedsReason).toBe(true)
    const refused = await b.decide(riley, id, approve)
    expect(refused.status).toBe(422)
    expect((await problemOf(refused)).code).toBe('KYB_APPROVAL_REASON_REQUIRED')

    await b.decide(riley, id, { ...approve, reason: 'MATCH_RULED_OUT' })
    expect(await b.row(id)).toMatchObject({
      state: 'approved',
      decisionReason: 'MATCH_RULED_OUT',
    })
    const moves = await t.db
      .select()
      .from(stateTransitions)
      .where(
        and(
          eq(stateTransitions.aggregateId, id),
          eq(stateTransitions.toState, 'approved')
        )
      )
    expect(moves).toEqual([
      expect.objectContaining({
        reason: 'MATCH_RULED_OUT',
        actorType: 'operator',
        actorId: riley.userId,
      }),
    ])
  })
})

describe('a change a reviewer asked for', () => {
  it('shows who was taken off after a check that was not clear, and what else changed', async () => {
    const dana = await h.customer()
    const { id } = await b.toReview(dana, detailsWith('viktor_dane'))
    await b.decide(riley, id, {
      decision: 'request_changes',
      reason: 'CHECK_PEOPLE',
    })
    // A save in between, and then the sending, of another company too
    const next = { ...DETAILS, company: 'example_freight' as const }
    await h.call('saveBusinessDraft', dana, { body: next })
    // Staff still read the company and the people that were checked, also
    // in the list, and the applicant their own draft
    const meanwhile = (await b.detail(riley, id)).application
    expect(meanwhile).toMatchObject({
      legalName: 'Example Bakery Lda',
      company: { legalName: 'Example Bakery Lda' },
      companyFinding: { outcome: 'clear' },
    })
    expect(meanwhile.people.map(({ name }) => name)).toContain('Viktor Dane')
    expect(
      (await queueOf(riley, { state: 'needs_info', id })).applications
    ).toEqual([expect.objectContaining({ legalName: 'Example Bakery Lda' })])
    expect((await b.view(dana)).application?.company?.pick).toBe(
      'example_freight'
    )
    const again = await b.toReview(dana, next)
    expect(again.id).toBe(id)

    const detail = await b.detail(riley, id)
    expect(detail.flags).toEqual(['REMOVED_AFTER_CHECK'])
    expect(detail.changes).toEqual({
      company: true,
      people: [
        { name: 'Marta Sol', change: 'added', fields: [] },
        { name: 'Viktor Dane', change: 'removed', fields: [] },
      ],
    })
    expect(detail.application).toMatchObject({
      submissions: 2,
      companyFinding: { outcome: 'refer', reason: 'REGISTRY_MISMATCH' },
    })
    expect(detail.approvalNeedsReason).toBe(true)
  })

  it('needs every part again, and keeps the flag in a new application', async () => {
    const dana = await h.customer()
    const { id } = await b.toReview(dana, detailsWith('hana_reyes'))
    await b.decide(riley, id, {
      decision: 'request_changes',
      reason: 'CHECK_COMPANY',
    })
    const partial = await h.call('saveBusinessDraft', dana, {
      body: { company: 'example_bakery' },
    })
    expect(partial.status).toBe(422)
    await b.toReview(dana, detailsWith('hana_reyes'))
    expect((await b.detail(riley, id)).changes).toEqual({
      company: false,
      people: [],
    })
    await b.decide(riley, id, {
      decision: 'reject',
      reason: 'OWNERSHIP_UNCLEAR',
    })
    const fresh = await b.toReview(dana)
    expect(fresh.id).not.toBe(id)
    expect((await b.detail(riley, fresh.id)).flags).toEqual([
      'REMOVED_AFTER_CHECK',
    ])
  })

  it('keeps what was reviewed when it is left unfinished after a save', async () => {
    const dana = await h.customer()
    const { id } = await b.toReview(dana, detailsWith('viktor_dane'))
    await b.decide(riley, id, {
      decision: 'request_changes',
      reason: 'CHECK_PEOPLE',
    })
    await h.call('saveBusinessDraft', dana, {
      body: { ...DETAILS, company: 'example_freight' },
    })
    h.advance(UNTOUCHED_DEADLINE_MS / 1000 + 1)
    await h.work()
    const { application } = await b.detail(riley, id)
    expect(application).toMatchObject({
      state: 'expired',
      legalName: 'Example Bakery Lda',
      companyFinding: { outcome: 'clear' },
    })
    expect(application.people.map(({ name }) => name)).toContain('Viktor Dane')
  })

  it('does not call a company changed that was saved over and put back', async () => {
    const dana = await h.customer()
    const { id } = await b.toReview(dana)
    await b.decide(riley, id, {
      decision: 'request_changes',
      reason: 'CHECK_COMPANY',
    })
    await h.call('saveBusinessDraft', dana, {
      body: { ...DETAILS, company: 'example_freight' },
    })
    await b.toReview(dana)
    const detail = await b.detail(riley, id)
    expect(detail.changes).toEqual({ company: false, people: [] })
    // A company that was saved and never sent was never checked
    expect(detail.replacedCompanies).toEqual([])
    expect(detail.flags).toEqual([])
  })
})

describe('a company whose check was not clear, swapped for another', () => {
  const studio = { ...DETAILS, company: 'example_studio' as const }
  const failed = {
    legalName: 'Example Studio Ltd',
    finding: { outcome: 'failed', reason: 'COMPANY_DISSOLVED' },
  }

  it.each([
    ['in the same application', 'request_changes', 'CHECK_COMPANY'],
    ['in a new one after a rejection', 'reject', 'BUSINESS_NOT_CONFIRMED'],
  ])(
    'is flagged %s, says what was found, and needs a reason to approve',
    async (_, decision, reason) => {
      const dana = await h.customer()
      const { id } = await b.toReview(dana, studio)
      expect((await b.decide(riley, id, { decision, reason })).status).toBe(200)
      const next = await b.toReview(dana)

      const detail = await b.detail(riley, next.id)
      expect(detail.application.legalName).toBe('Example Bakery Lda')
      expect(detail.flags).toEqual(['COMPANY_REPLACED'])
      expect(detail.replacedCompanies).toEqual([failed])
      expect(detail.approvalNeedsReason).toBe(true)
      const refused = await b.decide(riley, next.id, approve)
      expect(refused.status).toBe(422)
      expect(await verifiedAtOf(dana)).toBeNull()
      expect(
        (
          await b.decide(riley, next.id, {
            ...approve,
            reason: 'DETAILS_CONFIRMED',
          })
        ).status
      ).toBe(200)
    }
  )
})
