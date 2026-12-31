import { and, asc, desc, eq, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { can } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import { APPLICATION_AGGREGATE } from '~domain/onboarding/application'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import {
  auditLog,
  customers,
  kycApplications,
  stateTransitions,
} from '~server/db/schema'
import { contracts } from '~server/http/contracts'
import { applicationById } from '~server/onboarding/applications'
import { encodeApplicationCursor } from '~server/onboarding/review'
import { kycProvider } from '~server/providers/kyc'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  onboardingHarness,
  problemOf,
  type OnboardingHarness,
} from '~test/support/onboarding'

// readSnapshot as it is, with a way for a test to commit a change
// after the read's snapshot was taken and before it reads anything
const snapshot = vi.hoisted(() => ({
  before: undefined as (() => Promise<unknown>) | undefined,
}))
vi.mock('~server/db/snapshot', async (importOriginal) => {
  const real = await importOriginal<typeof import('~server/db/snapshot')>()
  const readSnapshot: typeof real.readSnapshot = (db, read) =>
    real.readSnapshot(db, async (tx) => {
      // The first statement fixes what the whole read sees
      await tx.execute(sql`SELECT 1`)
      const before = snapshot.before
      snapshot.before = undefined
      await before?.()
      return read(tx)
    })
  return { ...real, readSnapshot }
})

// The routes staff use for identity applications the provider could not
// decide: the queue, one application with its moves, and the decision.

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

const decide = (
  reviewer: Awaited<ReturnType<OnboardingHarness['person']>>,
  applicationId: string,
  body: Record<string, unknown>,
  key?: string
) =>
  h.call('decideKycApplication', reviewer, {
    params: { applicationId },
    body,
    key,
  })

describe('GET /api/ops/v1/kyc/applications', () => {
  it('lists what waits for a reviewer, the longest waiting first', async () => {
    const first = await h.inReview()
    const second = await h.inReview()
    // Not in the queue: the provider is still on it
    const other = await h.customer()
    await h.submit(other)

    const riley = await h.person(['ops_reviewer'])
    const response = await h.call('listKycReviewQueue', riley)
    expect(response.status).toBe(200)
    const { applications } = await response.json()
    const ids = applications.map(
      (application: { id: string }) => application.id
    )
    expect(ids.indexOf(first.applicationId)).toBeLessThan(
      ids.indexOf(second.applicationId)
    )
    expect(ids).not.toContain((await h.view(other)).application!.id)
    expect(
      applications.find(
        (application: { id: string }) => application.id === first.applicationId
      )
    ).toMatchObject({
      customerId: first.customer.id,
      userId: first.caller.userId,
      state: 'in_review',
      version: first.version,
      answers: { residenceCountry: 'PT' },
    })
  })
})

describe('GET /api/ops/v1/kyc/applications: filters and pages', () => {
  type Row = { id: string; state: string; createdAt: string; updatedAt: string }

  const list = async (
    caller: Awaited<ReturnType<OnboardingHarness['person']>>,
    query: Record<string, string> = {}
  ) => {
    const response = await h.call('listKycReviewQueue', caller, { query })
    expect(response.status, JSON.stringify(query)).toBe(200)
    return (await response.json()) as {
      applications: Row[]
      nextCursor: string | null
    }
  }
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id)

  /** Every page of a list, with a small page so there are several. */
  async function walk(
    caller: Awaited<ReturnType<OnboardingHarness['person']>>,
    query: Record<string, string>
  ) {
    const seen: Row[] = []
    let cursor: string | null = null
    do {
      const page = await list(caller, {
        ...query,
        limit: '2',
        ...(cursor ? { cursor } : {}),
      })
      expect(page.applications.length).toBeLessThanOrEqual(2)
      seen.push(...page.applications)
      cursor = page.nextCursor
    } while (cursor)
    return seen
  }

  it('narrows to one state, and shows every state with all', async () => {
    const waiting = await h.inReview()
    const decided = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    expect(
      (
        await decide(riley, decided.applicationId, {
          decision: 'approve',
          expectedVersion: decided.version,
        })
      ).status
    ).toBe(200)

    const queue = await list(riley)
    expect(ids(queue.applications)).toContain(waiting.applicationId)
    expect(ids(queue.applications)).not.toContain(decided.applicationId)
    expect(queue.applications.every((row) => row.state === 'in_review')).toBe(
      true
    )

    const approved = await list(riley, { state: 'approved' })
    expect(ids(approved.applications)).toContain(decided.applicationId)
    expect(ids(approved.applications)).not.toContain(waiting.applicationId)
    expect(approved.applications.every((row) => row.state === 'approved')).toBe(
      true
    )

    const all = await list(riley, { state: 'all' })
    expect(ids(all.applications)).toEqual(
      expect.arrayContaining([waiting.applicationId, decided.applicationId])
    )
  })

  it('finds one application by its exact id, within the state asked for', async () => {
    const { applicationId } = await h.inReview()
    const avery = await h.person(['auditor'])

    const found = await list(avery, { id: applicationId })
    expect(ids(found.applications)).toEqual([applicationId])
    expect(found.nextCursor).toBeNull()
    expect(
      ids((await list(avery, { id: applicationId, state: 'all' })).applications)
    ).toEqual([applicationId])
    expect(
      (await list(avery, { id: applicationId, state: 'approved' })).applications
    ).toEqual([])
    expect(
      (await list(avery, { id: crypto.randomUUID(), state: 'all' }))
        .applications
    ).toEqual([])
  })

  it('names who applied on every row', async () => {
    const { applicationId, caller } = await h.inReview()
    const avery = await h.person(['auditor'])
    const [row] = (await list(avery, { id: applicationId })).applications
    expect(row).toMatchObject({
      userId: caller.userId,
      applicant: {
        name: `User ${caller.userId}`,
        email: `${caller.userId}@example.org`,
      },
    })
  })

  it('names the people of a page in one call to the sign-in provider', async () => {
    await h.inReview()
    await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    const find = vi.spyOn(h.memory.adapter.users, 'find')
    const findMany = vi.spyOn(h.memory.adapter.users, 'findMany')
    try {
      const page = await list(riley, { limit: '5' })
      expect(page.applications.length).toBeGreaterThan(1)
      expect(find).not.toHaveBeenCalled()
      expect(findMany).toHaveBeenCalledTimes(1)

      findMany.mockClear()
      const response = await h.call('getKycApplication', riley, {
        params: { applicationId: page.applications[0].id },
      })
      expect(response.status).toBe(200)
      expect(find).not.toHaveBeenCalled()
      expect(findMany).toHaveBeenCalledTimes(1)
    } finally {
      find.mockRestore()
      findMany.mockRestore()
    }
  })

  it('walks the queue a page at a time, each once, the longest waiting first', async () => {
    await h.inReview()
    await h.inReview()
    await h.inReview()
    const riley = await h.person(['ops_reviewer'])

    const seen = await walk(riley, {})
    const expected = await t.db
      .select({ id: kycApplications.id })
      .from(kycApplications)
      .where(eq(kycApplications.state, 'in_review'))
      .orderBy(asc(kycApplications.updatedAt), asc(kycApplications.id))
    expect(seen.length).toBeGreaterThan(2)
    expect(ids(seen)).toEqual(ids(expected))
  })

  it('walks every application a page at a time, each once, the newest first', async () => {
    await h.inReview()
    const avery = await h.person(['auditor'])

    const seen = await walk(avery, { state: 'all' })
    const expected = await t.db
      .select({ id: kycApplications.id })
      .from(kycApplications)
      .orderBy(desc(kycApplications.createdAt), desc(kycApplications.id))
    expect(ids(seen)).toEqual(ids(expected))
  })

  it.each([
    ['text that is not a cursor', { cursor: 'not-a-cursor' }],
    [
      'a cursor of another list',
      {
        cursor: encodeApplicationCursor('all', {
          at: new Date(),
          id: crypto.randomUUID(),
        }),
      },
    ],
    [
      'a cursor with an id that is not one',
      {
        cursor: Buffer.from(
          JSON.stringify(['kyc:in_review', new Date().toISOString(), 'x'])
        ).toString('base64url'),
      },
    ],
    ['a state that is not one', { state: 'held' }],
    ['an id that is not one', { id: 'not-an-id' }],
    ['a page of none', { limit: '0' }],
    ['a page too long', { limit: '101' }],
  ])('refuses %s', async (_, query) => {
    const riley = await h.person(['ops_reviewer'])
    const response = await h.call('listKycReviewQueue', riley, { query })
    expect(response.status).toBe(422)
  })
})

describe('a member of staff who is also an applicant', () => {
  it('never sees their own application, in the queue or by its id', async () => {
    for (const role of ['ops_reviewer', 'ops_admin', 'auditor'] as const) {
      const staff = await h.person(['customer', role])
      await h.submit(staff)
      await h.pick(staff, 'refer')
      const own = (await h.until(staff, 'with_reviewer')).application!.id
      const other = await h.inReview()

      const read = await h.call('getKycApplication', staff, {
        params: { applicationId: own },
      })
      expect(read.status, role).toBe(404)
      expect((await problemOf(read)).code).toBe('NOT_FOUND')

      const queue = await (await h.call('listKycReviewQueue', staff)).json()
      const ids = queue.applications.map((a: { id: string }) => a.id)
      expect(ids, role).not.toContain(own)
      expect(ids, role).toContain(other.applicationId)
      // Nor in every state, nor by its exact id
      const queries: Record<string, string>[] = [
        { state: 'all' },
        { state: 'all', id: own },
      ]
      for (const query of queries) {
        const page = await (
          await h.call('listKycReviewQueue', staff, { query })
        ).json()
        expect(
          page.applications.map((a: { id: string }) => a.id),
          role
        ).not.toContain(own)
      }

      // Someone else still sees it
      const avery = await h.person(['auditor'])
      expect(
        (
          await h.call('getKycApplication', avery, {
            params: { applicationId: own },
          })
        ).status
      ).toBe(200)
      const theirs = await (await h.call('listKycReviewQueue', avery)).json()
      expect(theirs.applications.map((a: { id: string }) => a.id)).toContain(
        own
      )
    }
  })
})

describe('GET /api/ops/v1/kyc/applications/{applicationId}', () => {
  it('reads the application and its moves at one moment', async () => {
    const { applicationId, version, caller } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    // Another reviewer approves once the read has begun
    snapshot.before = async () => {
      const reviewer = await h.person(['ops_reviewer'])
      const response = await decide(reviewer, applicationId, {
        decision: 'approve',
        expectedVersion: version,
      })
      expect(response.status).toBe(200)
    }
    const during = await (
      await h.call('getKycApplication', riley, { params: { applicationId } })
    ).json()
    expect(snapshot.before).toBeUndefined()
    expect(during.application.state).toBe('in_review')
    expect(during.timeline.at(-1).to).toBe('in_review')

    const after = await (
      await h.call('getKycApplication', riley, { params: { applicationId } })
    ).json()
    expect(after.application.state).toBe('approved')
    expect(after.timeline.at(-1).to).toBe('approved')
    expect((await h.view(caller)).status).toBe('approved')
  })

  it('shows every move, with its reason and who made it', async () => {
    const { applicationId } = await h.inReview()
    const avery = await h.person(['auditor'])
    const response = await h.call('getKycApplication', avery, {
      params: { applicationId },
    })
    expect(response.status).toBe(200)
    const { application, timeline } = await response.json()
    expect(application).toMatchObject({
      id: applicationId,
      state: 'in_review',
      providerReference: expect.stringMatching(/^mock_kyc_/),
    })
    expect(
      timeline.map((move: { to: string; reason: string | null }) => [
        move.to,
        move.reason,
      ])
    ).toEqual([
      ['draft', null],
      ['submitted', null],
      ['hosted_check', null],
      ['checking', null],
      ['in_review', 'FACE_NOT_MATCHED'],
    ])
    expect(timeline[1].actor.type).toBe('user')
    expect(timeline[4].actor).toEqual({ type: 'system', id: null, name: null })
  })

  it("shows staff the provider's own words, and the customer none of them", async () => {
    // A scripted provider asks for something the product has no
    // question for, so the application waits for a reviewer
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
    const waiting = await h.until(sam, 'with_reviewer')
    const applicationId = waiting.application!.id

    const riley = await h.person(['ops_reviewer'])
    const response = await h.call('getKycApplication', riley, {
      params: { applicationId },
    })
    expect(response.status).toBe(200)
    const { timeline } = await response.json()
    expect(timeline.at(-1)).toMatchObject({
      to: 'in_review',
      reason: 'INFO_REQUEST_UNKNOWN',
      providerReason: 'proof_of_address',
    })
    // A move without words of the provider says so plainly
    expect(timeline[0]).toMatchObject({ to: 'draft', providerReason: null })

    // The customer's route carries none of it
    const customerText = JSON.stringify(await h.view(sam))
    expect(customerText).not.toContain('proof_of_address')
    expect(customerText).not.toContain('providerReason')
    expect(customerText).not.toContain('INFO_REQUEST_UNKNOWN')
  })

  it.each([
    ['said without a reason', undefined],
    ['said in its own words', 'J. Doe looks like someone on a list'],
    ['said with a code of its own', 'FACE_COMPARISON_V2'],
  ])('keeps none of what a provider %s', async (_, reason) => {
    const mock = kycProvider.get()
    kycProvider.override({
      createSession: (input) => mock.createSession(input),
      getResult: async () => ({
        status: 'in_review',
        reason: reason as never,
      }),
    })
    const sam = await h.customer()
    await h.submit(sam)
    const { application } = await h.until(sam, 'with_reviewer')
    const riley = await h.person(['ops_reviewer'])
    const { timeline } = await (
      await h.call('getKycApplication', riley, {
        params: { applicationId: application!.id },
      })
    ).json()
    expect(timeline.at(-1)).toMatchObject({
      to: 'in_review',
      reason: 'REFERRED_TO_REVIEW',
      providerReason: null,
    })
    const [move] = await t.db
      .select()
      .from(stateTransitions)
      .where(
        and(
          eq(stateTransitions.aggregateId, application!.id),
          eq(stateTransitions.toState, 'in_review')
        )
      )
    expect(move.detail).toEqual({})
  })

  it('answers, for approve and reject, whether the caller may take them', async () => {
    const { applicationId, caller } = await h.inReview()
    const read = async (
      who: Awaited<ReturnType<OnboardingHarness['person']>>
    ) =>
      (
        await h.call('getKycApplication', who, { params: { applicationId } })
      ).json()

    const riley = await h.person(['ops_reviewer'])
    const detail = await read(riley)
    expect(detail.actions).toEqual({
      approve: { allowed: true },
      reject: { allowed: true },
    })
    expect(detail.application.applicant).toEqual({
      name: `User ${caller.userId}`,
      email: `${caller.userId}@example.org`,
    })

    const avery = await h.person(['auditor'])
    expect((await read(avery)).actions.approve).toEqual({
      allowed: false,
      reason: 'KYC_DECIDE_NOT_PERMITTED',
      message: 'Your role can look at identity reviews but cannot decide them.',
    })

    // Once decided, the answer says so, and names who decided
    const decided = await (
      await decide(riley, applicationId, {
        decision: 'reject',
        reason: 'DOCUMENT_UNREADABLE',
        expectedVersion: detail.application.version,
      })
    ).json()
    for (const body of [decided, await read(avery)]) {
      expect(body.actions.reject).toEqual({
        allowed: false,
        reason: 'KYC_APPLICATION_NOT_IN_REVIEW',
        message: 'This application was rejected already. It is decided once.',
      })
      expect(body.timeline.at(-1).actor).toEqual({
        type: 'operator',
        id: riley.userId,
        name: `User ${riley.userId}`,
      })
    }
  })

  it('sends the audit trail only to the roles that read the audit log, with the decision once', async () => {
    const { applicationId, version } = await h.inReview()
    const trailOf = async (roles: Role[]) => {
      const caller = await h.person(roles)
      const response = await h.call('getKycApplication', caller, {
        params: { applicationId },
      })
      expect(response.status).toBe(200)
      return (await response.json()).auditTrail as {
        entries: { action: string; actor: { id: string | null } }[]
        truncated: boolean
      } | null
    }

    expect(await trailOf(['ops_reviewer'])).toBeNull()
    const before = await trailOf(['auditor'])
    expect(before?.truncated).toBe(false)
    expect(before?.entries.map((entry) => entry.action)).not.toContain(
      'onboarding.application.decided'
    )

    const morgan = await h.person(['ops_admin'])
    const decided = await decide(morgan, applicationId, {
      decision: 'approve',
      expectedVersion: version,
    })
    const { auditTrail } = await decided.json()
    const decisions = auditTrail.entries.filter(
      (entry: { action: string }) =>
        entry.action === 'onboarding.application.decided'
    )
    expect(decisions).toEqual([
      expect.objectContaining({
        actor: {
          type: 'operator',
          id: morgan.userId,
          name: `User ${morgan.userId}`,
        },
        severity: 'high',
      }),
    ])
    // Nothing of the answers the person gave is in the summary
    expect(JSON.stringify(auditTrail)).not.toMatch(/residenceCountry|PT\b/)
  })

  it('answers 404 for an id it does not know, and 422 for one that is no id', async () => {
    const riley = await h.person(['ops_reviewer'])
    const missing = await h.call('getKycApplication', riley, {
      params: { applicationId: crypto.randomUUID() },
    })
    expect(missing.status).toBe(404)
    expect((await problemOf(missing)).code).toBe('NOT_FOUND')

    const malformed = await h.call('getKycApplication', riley, {
      params: { applicationId: 'not-an-id' },
    })
    expect(malformed.status).toBe(422)
  })
})

describe('POST /api/ops/v1/kyc/applications/{applicationId}/decision', () => {
  it('approves: the customer is verified in the same change, and may move money', async () => {
    const { caller, customer, applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])

    const response = await decide(riley, applicationId, {
      decision: 'approve',
      expectedVersion: version,
    })
    expect(response.status).toBe(200)
    const { application, timeline } = await response.json()
    expect(application).toMatchObject({
      state: 'approved',
      version: version + 1,
      outcomeReason: null,
    })
    expect(timeline.at(-1)).toMatchObject({
      from: 'in_review',
      to: 'approved',
      actor: { type: 'operator', id: riley.userId },
    })

    const [row] = await t.db
      .select()
      .from(customers)
      .where(eq(customers.id, customer.id))
    expect(row.verifiedAt).not.toBeNull()
    expect(await h.view(caller)).toMatchObject({ status: 'approved' })
    const capabilities = await (await h.call('getCapabilities', caller)).json()
    expect(capabilities.capabilities.deposit).toEqual({ allowed: true })

    const audit = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, applicationId))
    expect(
      audit.find((entry) => entry.action === 'onboarding.application.decided')
    ).toMatchObject({
      actorType: 'operator',
      actorId: riley.userId,
      severity: 'high',
      after: { state: 'approved', reason: null, retryAllowed: false },
    })
    const verified = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'customers.customer.verified'),
          eq(auditLog.entityId, customer.id)
        )
      )
    expect(verified[0]).toMatchObject({
      actorType: 'operator',
      actorId: riley.userId,
    })
  })

  it('rejects with a reason the person may hear, and lets them try again', async () => {
    const { caller, applicationId, version } = await h.inReview()
    const morgan = await h.person(['ops_admin'])
    const response = await decide(morgan, applicationId, {
      decision: 'reject',
      reason: 'DETAILS_DO_NOT_MATCH',
      expectedVersion: version,
    })
    expect(response.status).toBe(200)
    expect((await response.json()).application).toMatchObject({
      state: 'rejected',
      outcomeReason: 'DETAILS_DO_NOT_MATCH',
      retryAllowed: true,
    })
    expect(await h.view(caller)).toMatchObject({
      status: 'declined_can_retry',
      application: { declineReason: 'DETAILS_DO_NOT_MATCH' },
    })
  })

  it('rejects for good with a reason the person is not told', async () => {
    const { caller, applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    await decide(riley, applicationId, {
      decision: 'reject',
      reason: 'SUSPECTED_FRAUD',
      expectedVersion: version,
    })
    const view = await h.view(caller)
    expect(view).toMatchObject({
      status: 'declined_final',
      application: { declineReason: null },
    })
    expect(JSON.stringify(view)).not.toContain('SUSPECTED_FRAUD')
    expect(JSON.stringify(view)).not.toContain(riley.userId)
  })

  it('refuses a decision made on an old copy, and changes nothing', async () => {
    const { applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    const response = await decide(riley, applicationId, {
      decision: 'approve',
      expectedVersion: version - 1,
    })
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('STALE_RECORD')

    const current = await h.call('getKycApplication', riley, {
      params: { applicationId },
    })
    expect((await current.json()).application).toMatchObject({
      state: 'in_review',
      version,
    })
  })

  it('refuses to decide an application that is not waiting for a reviewer', async () => {
    const { applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    const first = await decide(riley, applicationId, {
      decision: 'approve',
      expectedVersion: version,
    })
    const { application } = await first.json()

    // On the fresh copy: the answer is about the record, not the copy
    const second = await decide(riley, applicationId, {
      decision: 'reject',
      reason: 'SUSPECTED_FRAUD',
      expectedVersion: application.version,
    })
    expect(second.status).toBe(409)
    expect((await problemOf(second)).code).toBe('KYC_APPLICATION_NOT_IN_REVIEW')
  })

  it('lets one of two reviewers who decide at the same moment win', async () => {
    const { applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    const morgan = await h.person(['ops_admin'])

    const [approve, reject] = await Promise.all([
      decide(riley, applicationId, {
        decision: 'approve',
        expectedVersion: version,
      }),
      decide(morgan, applicationId, {
        decision: 'reject',
        reason: 'SUSPECTED_FRAUD',
        expectedVersion: version,
      }),
    ])
    const statuses = [approve.status, reject.status].sort()
    expect(statuses).toEqual([200, 409])
    const loser = approve.status === 409 ? approve : reject
    expect((await problemOf(loser)).code).toBe('STALE_RECORD')

    const decided = await t.db
      .select()
      .from(stateTransitions)
      .where(
        and(
          eq(stateTransitions.aggregateType, APPLICATION_AGGREGATE),
          eq(stateTransitions.aggregateId, applicationId),
          eq(stateTransitions.fromState, 'in_review')
        )
      )
    expect(decided).toHaveLength(1)
  })

  it('runs a repeated decision once', async () => {
    const { applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    const key = crypto.randomUUID()
    const body = { decision: 'approve', expectedVersion: version }
    const first = await decide(riley, applicationId, body, key)
    const second = await decide(riley, applicationId, body, key)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(second.headers.get('idempotent-replayed')).toBe('true')
    expect(await second.json()).toEqual(await first.json())
  })

  it('does not let a reviewer decide their own application', async () => {
    const reviewer = await h.person(['customer', 'ops_reviewer'])
    await h.submit(reviewer)
    await h.pick(reviewer, 'refer')
    const view = await h.until(reviewer, 'with_reviewer')
    const detail = await (
      await h.call('getKycApplication', await h.person(['auditor']), {
        params: { applicationId: view.application!.id },
      })
    ).json()

    const applicationId = view.application!.id
    const response = await decide(reviewer, applicationId, {
      decision: 'approve',
      expectedVersion: detail.application.version,
    })
    // As for an id that does not exist, as reading it answers: nothing
    // says whose application it is or what became of it
    const missing = await decide(reviewer, crypto.randomUUID(), {
      decision: 'approve',
      expectedVersion: 1,
    })
    expect(response.status).toBe(404)
    const problem = await problemOf(response)
    // The same answer, but for the id of the request
    expect(problem).toEqual({
      ...(await problemOf(missing)),
      requestId: problem.requestId,
    })
    expect(problem.code).toBe('NOT_FOUND')
    expect(JSON.stringify(problem)).not.toMatch(/OWN_APPLICATION|own/i)
    expect((await h.view(reviewer)).status).toBe('with_reviewer')

    // Before anything else: an old version is not told apart either
    const stale = await decide(reviewer, applicationId, {
      decision: 'approve',
      expectedVersion: detail.application.version - 1,
    })
    expect(stale.status).toBe(404)

    // The code is kept for staff, in an audit row the rollback leaves
    const refused = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'onboarding.application.decision_refused'),
          eq(auditLog.entityId, applicationId)
        )
      )
    expect(refused).toHaveLength(2)
    expect(refused[0]).toMatchObject({
      actorId: reviewer.userId,
      severity: 'high',
      after: { reason: 'KYC_OWN_APPLICATION' },
    })
  })

  it("looks at the reviewer's roles again once it holds the row", async () => {
    const { applicationId, version, caller } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])

    // An admin takes the role away while the request waits for the row.
    // The request passed the check made before its transaction began.
    let settled = false
    const { request } = await withTx(t.db, async (tx) => {
      await applicationById(tx, applicationId, { lock: true })
      await setRoles(tx, { userId: riley.userId, roles: [], grantedBy: 'x' })
      const request = decide(riley, applicationId, {
        decision: 'approve',
        expectedVersion: version,
      }).finally(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      // In an object, so the transaction does not wait for the request
      return { request }
    })

    const response = await request
    expect(response.status).toBe(403)
    expect((await problemOf(response)).code).toBe('FORBIDDEN')
    expect((await h.view(caller)).status).toBe('with_reviewer')
  })

  it('takes only a reason from the list', async () => {
    const { applicationId, version } = await h.inReview()
    const riley = await h.person(['ops_reviewer'])
    for (const body of [
      { decision: 'reject', reason: 'NOT_A_REASON', expectedVersion: version },
      { decision: 'reject', expectedVersion: version },
      { decision: 'hold', expectedVersion: version },
      { decision: 'approve' },
    ]) {
      const response = await decide(riley, applicationId, body)
      expect(response.status, JSON.stringify(body)).toBe(422)
    }
  })
})

describe('every role against every ops route', () => {
  const opsRoutes = contracts.filter((contract) =>
    contract.path.startsWith('/api/ops/v1/kyc/')
  )

  it('covers the three routes', () => {
    expect(opsRoutes.map((contract) => contract.operationId).sort()).toEqual([
      'decideKycApplication',
      'getKycApplication',
      'listKycReviewQueue',
    ])
  })

  const rows = [...ROLES, null].flatMap((role) =>
    opsRoutes.map((contract) => [role ?? 'no role', contract] as const)
  )

  it.each(rows)('%s calling %s', async (roleName, contract) => {
    const roles = roleName === 'no role' ? [] : [roleName as Role]
    const caller = await h.person(roles)
    const target = await h.inReview()
    const response = await h.call(contract.operationId, caller, {
      params: { applicationId: target.applicationId },
      body:
        contract.method === 'POST'
          ? { decision: 'approve', expectedVersion: target.version }
          : undefined,
    })

    if (!can(roles, contract.permission!)) {
      expect(response.status).toBe(403)
      expect((await problemOf(response)).code).toBe('FORBIDDEN')
      expect((await h.view(target.caller)).status).toBe('with_reviewer')
      return
    }
    expect(response.status).toBe(200)
    if (contract.method === 'POST') {
      expect((await h.view(target.caller)).status).toBe('approved')
    }
  })

  it('opens reading to reviewers, admins and auditors, and deciding to reviewers and admins', () => {
    const allowed = (permission: 'ops:kyc:read' | 'ops:kyc:decide') =>
      ROLES.filter((role) => can([role], permission))
    expect(allowed('ops:kyc:read')).toEqual([
      'ops_reviewer',
      'ops_admin',
      'auditor',
    ])
    expect(allowed('ops:kyc:decide')).toEqual(['ops_reviewer', 'ops_admin'])
  })
})
