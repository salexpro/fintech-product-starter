import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { SANDBOX_COMPANIES, SANDBOX_PEOPLE } from '~domain/business/sandbox'
import { sendingOf } from '~server/business/applications'
import { businessNameOf, legalNameOf } from '~server/customers/legal-name'
import { customerOfUser } from '~server/customers/customers'
import {
  auditLog,
  customers,
  idempotencyRecords,
  kybApplications,
  kybParties,
  kycApplications,
  mockProviderRecords,
  outboxEvents,
  stateTransitions,
} from '~server/db/schema'
import { ProviderError } from '~server/providers'
import { kybProvider, type KybPort } from '~server/providers/kyb'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  businessSteps,
  DETAILS,
  detailsWith,
  type BusinessSteps,
} from '~test/support/business'
import {
  ANSWERS,
  onboardingHarness,
  problemOf,
  type Caller,
  type OnboardingHarness,
} from '~test/support/onboarding'

// Business onboarding as the applicant meets it: the draft, the sending,
// the checks in the background and what a decision opens.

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
afterEach(() => kybProvider.override(undefined))

const applicationsOf = (customerId: string) =>
  t.db
    .select()
    .from(kybApplications)
    .where(eq(kybApplications.customerId, customerId))
const depositFor = (caller: Caller) =>
  h.call('createDeposit', caller, {
    body: { amount: '100.00', fundingSourceId: 'fs_demo_checking' },
  })
/** Whether a deposit is refused, and with which code. */
const refusedWith = async (caller: Caller) => {
  const response = await depositFor(caller)
  return response.status === 403 ? (await problemOf(response)).code : null
}

describe('a business that is approved', () => {
  it('deposits and withdraws as any customer does, and goes by its legal name', async () => {
    const user = h.memory.addUser({
      name: 'Visitor 4821',
      twoFactorEnabled: true,
      totpCode: '123456',
    })
    const { setRoles } = await import('~server/authz/roles')
    await t.db.transaction((tx) =>
      setRoles(tx, { userId: user.id, roles: ['customer'], grantedBy: 'test' })
    )
    const dana: Caller = {
      userId: user.id,
      headers: h.memory.signIn(user.id).headers,
    }
    expect((await b.view(dana)).status).toBe('not_started')

    const { id } = await b.toReview(dana)
    // Clear checks approve nothing by themselves
    expect((await b.view(dana)).status).toBe('with_reviewer')
    expect(await refusedWith(dana)).toBe('IDENTITY_NOT_VERIFIED')
    const waiting = (await customerOfUser(t.db, dana.userId))!
    expect(await legalNameOf(t.db, waiting)).toBeNull()

    expect((await b.decide(riley, id, { decision: 'approve' })).status).toBe(
      200
    )
    expect((await b.view(dana)).status).toBe('approved')
    const customer = (await customerOfUser(t.db, dana.userId))!
    expect(customer).toMatchObject({ kind: 'business', status: 'active' })
    expect(await legalNameOf(t.db, customer)).toBe('Example Bakery Lda')

    expect((await depositFor(dana)).status).toBe(201)
    for (let round = 0; round < 4; round += 1) {
      await h.work()
      h.advance(30)
    }
    // Until the bank can no longer take it back
    h.advance(5 * 24 * 3600)
    const body = { amount: '40.00', fundingSourceId: 'fs_demo_checking' }
    expect(
      (
        await h.call('verifyStepUp', dana, {
          body: {
            scope: 'withdrawal:create',
            request: { body },
            method: 'totp',
            code: '123456',
          },
        })
      ).status
    ).toBe(200)
    const withdrawal = await h.call('createWithdrawal', dana, { body })
    expect(withdrawal.status, await withdrawal.clone().text()).toBe(201)

    // Nothing more to apply for
    const again = await b.submit(dana)
    expect(again.status).toBe(409)
    expect((await problemOf(again)).code).toBe('BUSINESS_ALREADY_VERIFIED')
  })
})

describe('the first draft', () => {
  it('makes the customer a business, with an audit row, and may leave parts out', async () => {
    const dana = await h.customer()
    const response = await h.call('saveBusinessDraft', dana, {
      body: { company: 'example_studio' },
    })
    expect(response.status).toBe(200)
    // Ids and a status: the idempotency record keeps this for a day
    const body = await response.json()
    expect(Object.keys(body).sort()).toEqual(['applicationId', 'status'])
    expect(body.status).toBe('in_progress')

    const view = await b.view(dana)
    expect(view.application).toMatchObject({
      state: 'draft',
      company: { legalName: 'Example Studio Ltd', pick: 'example_studio' },
      people: [],
    })
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'customers.customer.kind_changed'),
          eq(auditLog.entityId, dana.customer.id)
        )
      )
    expect(row).toMatchObject({
      actorId: dana.userId,
      before: { kind: 'person' },
      after: { kind: 'business' },
    })
  })

  it('is one draft when two arrive at the same moment', async () => {
    for (let round = 0; round < 5; round += 1) {
      const dana = await h.customer()
      const answers = await Promise.all(
        ['example_bakery', 'example_freight', 'example_studio'].map((company) =>
          h.call('saveBusinessDraft', dana, { body: { company } })
        )
      )
      expect(answers.map(({ status }) => status)).toEqual([200, 200, 200])
      expect(await applicationsOf(dana.customer.id)).toHaveLength(1)
    }
  })

  it('and a first identity draft at the same moment leave one of the two', async () => {
    for (let round = 0; round < 5; round += 1) {
      const sam = await h.customer()
      const [business, person] = await Promise.all([
        h.call('saveBusinessDraft', sam, { body: {} }),
        h.call('saveOnboardingDraft', sam, { body: {} }),
      ])
      expect([business.status, person.status].sort()).toEqual([200, 409])
      const refused = business.status === 409 ? business : person
      expect((await problemOf(refused)).code).toBe(
        business.status === 409 ? 'CUSTOMER_IS_PERSON' : 'CUSTOMER_IS_BUSINESS'
      )
    }
  })

  it('keeps the people of the last save, and only those', async () => {
    const dana = await h.customer()
    await h.call('saveBusinessDraft', dana, { body: DETAILS })
    await h.call('saveBusinessDraft', dana, { body: detailsWith('ivo_lund') })
    const { application } = await b.view(dana)
    expect(application?.people.map(({ pick }) => pick)).toEqual([
      null,
      'ivo_lund',
    ])
  })
})

describe('the wrong kind', () => {
  it('is refused by both sides, before and after a verification', async () => {
    const sam = await h.customer()
    await h.submit(sam)
    const response = await b.submit(sam)
    expect(response.status).toBe(409)
    expect((await problemOf(response)).code).toBe('CUSTOMER_IS_PERSON')
    expect((await b.view(sam)).open).toBe(false)
    expect((await customerOfUser(t.db, sam.userId))?.kind).toBe('person')

    const dana = await h.customer()
    await h.call('saveBusinessDraft', dana, { body: {} })
    for (const operation of ['saveOnboardingDraft', 'submitOnboarding']) {
      const refused = await h.call(operation, dana, { body: ANSWERS })
      expect(refused.status).toBe(409)
      expect((await problemOf(refused)).code).toBe('CUSTOMER_IS_BUSINESS')
    }
  })

  it('is refused by Postgres too', async () => {
    const sam = await h.customer()
    expect(
      await pgError(
        t.db.insert(kybApplications).values({ customerId: sam.customer.id })
      )
    ).toMatchObject({ constraint: 'kyb_applications_customer_kind_fk' })

    const dana = await h.customer()
    await h.call('saveBusinessDraft', dana, { body: {} })
    expect(
      await pgError(
        t.db.insert(kycApplications).values({ customerId: dana.customer.id })
      )
    ).toMatchObject({ constraint: 'kyc_applications_customer_kind_fk' })
    expect(
      await pgError(
        t.db
          .update(customers)
          .set({ kind: 'person' })
          .where(eq(customers.id, dana.customer.id))
      )
    ).toMatchObject({ constraint: 'kyb_applications_customer_kind_fk' })
  })
})

describe('a sending', () => {
  it('is held to the rules of ownership, with the part of the form that is wrong', async () => {
    const dana = await h.customer()
    const tooMuch = await b.submit(dana, {
      ...DETAILS,
      applicant: { ...DETAILS.applicant, shareBps: 6_001 },
    })
    expect(tooMuch.status).toBe(422)
    expect((await problemOf(tooMuch)).errors).toEqual([
      expect.objectContaining({ path: 'people' }),
    ])
    const nobody = await b.submit(dana, {
      ...DETAILS,
      applicant: { ...DETAILS.applicant, shareBps: 2_499 },
      people: [],
    })
    expect((await problemOf(nobody)).errors).toEqual([
      expect.objectContaining({ path: 'noOwnerReason' }),
    ])
    // A refused sending leaves no trace of a business
    expect((await customerOfUser(t.db, dana.userId))?.kind).toBe('person')
  })

  it('cannot change while it is checked or reviewed', async () => {
    const dana = await h.customer()
    await b.submit(dana)
    for (const operation of ['saveBusinessDraft', 'submitBusiness']) {
      const response = await h.call(operation, dana, { body: DETAILS })
      expect(response.status).toBe(409)
      expect((await problemOf(response)).code).toBe(
        'BUSINESS_APPLICATION_LOCKED'
      )
    }
  })

  it('answers a replay with the first answer, and not once it was declined', async () => {
    const dana = await h.customer()
    const key = crypto.randomUUID()
    const first = await b.submit(dana, DETAILS, key)
    const replay = await b.submit(dana, DETAILS, key)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    const { applicationId } = await first.json()
    expect(await replay.json()).toMatchObject({ applicationId })

    for (let i = 0; i < 8; i += 1) {
      await h.work()
      h.advance(5)
    }
    await b.decide(riley, applicationId, {
      decision: 'reject',
      reason: 'OWNERSHIP_UNCLEAR',
    })
    expect((await b.submit(dana, DETAILS, key)).status).toBe(409)
  })
})

describe('an application that is not approved', () => {
  it('leaves the business unable to move money after a rejection, whatever the reason', async () => {
    for (const [reason, status, code] of [
      ['OWNERSHIP_UNCLEAR', 'declined_can_retry', 'IDENTITY_NOT_VERIFIED'],
      ['SUSPECTED_FRAUD', 'declined_final', 'IDENTITY_DECLINED'],
    ] as const) {
      const dana = await h.customer()
      const { id } = await b.toReview(dana)
      expect(
        (await b.decide(riley, id, { decision: 'reject', reason })).status
      ).toBe(200)
      const view = await b.view(dana)
      expect(view.status).toBe(status)
      expect(view.application?.declineReason).toBe(
        reason === 'SUSPECTED_FRAUD' ? null : reason
      )
      expect(JSON.stringify(view)).not.toContain('SUSPECTED_FRAUD')
      expect(await refusedWith(dana)).toBe(code)
      expect((await customerOfUser(t.db, dana.userId))?.verifiedAt).toBeNull()

      const next = await b.submit(dana)
      if (status === 'declined_final') {
        expect((await problemOf(next)).code).toBe('BUSINESS_APPLICATION_CLOSED')
      } else {
        expect(next.status).toBe(200)
      }
    }
  })

  it('never tells the applicant who was flagged or what was found', async () => {
    const dana = await h.customer()
    const { id } = await b.toReview(dana, detailsWith('viktor_dane'))
    await b.decide(riley, id, {
      decision: 'request_changes',
      reason: 'CHECK_PEOPLE',
    })
    const view = await b.view(dana)
    expect(view.status).toBe('more_needed')
    expect(view.application?.requestedChange).toBe('CHECK_PEOPLE')
    expect(JSON.stringify(view)).not.toMatch(
      /IDENTITY_NOT_CONFIRMED|"failed"|outcome|finding|CHECKS_REPORTED/
    )
    expect(await refusedWith(dana)).toBe('IDENTITY_NOT_VERIFIED')
  })
})

describe('the checks', () => {
  it('try again after an outage, and open one case', async () => {
    const dana = await h.customer()
    const sent = await b.submit(dana, { ...DETAILS, company: 'example_outage' })
    const { applicationId } = await sent.json()
    await h.work()
    expect((await b.row(applicationId)).state).toBe('submitted')
    // Past the wait before the next attempt
    await t.db.execute(
      sql`UPDATE outbox_events SET next_attempt_at = now() WHERE aggregate_id = ${applicationId}`
    )
    await h.work()
    expect((await b.row(applicationId)).state).toBe('checking')
    const cases = await t.db
      .select()
      .from(mockProviderRecords)
      .where(
        eq(mockProviderRecords.idempotencyKey, `kyb-case:${applicationId}:1`)
      )
    expect(cases).toHaveLength(1)
  })

  it('count someone the answer leaves out as failed, and keep no words of the provider', async () => {
    const mock = kybProvider.get()
    kybProvider.override({
      openCase: (input) => mock.openCase(input),
      getCase: async () => ({
        status: 'done',
        company: {
          outcome: 'refer',
          reason: 'Marta Sol runs another company',
        },
        parties: [],
      }),
    } satisfies KybPort)
    const dana = await h.customer()
    const { id } = await b.toReview(dana)
    expect(await sendingOf(t.db, id, 1)).toMatchObject({
      companyOutcome: 'refer',
      companyReason: 'PROVIDER_REJECTED',
    })
    const parties = await t.db
      .select()
      .from(kybParties)
      .where(eq(kybParties.applicationId, id))
    expect(parties.map(({ outcome, reason }) => [outcome, reason])).toEqual([
      ['failed', 'NOT_IN_ANSWER'],
      ['failed', 'NOT_IN_ANSWER'],
    ])
    const moves = await t.db
      .select()
      .from(stateTransitions)
      .where(eq(stateTransitions.aggregateId, id))
    expect(
      JSON.stringify(moves, (_, v) => (typeof v === 'bigint' ? '' : v))
    ).not.toContain('Marta')
  })
})

describe('an application that was closed', () => {
  it('says that the checks could not be finished when the provider refused, and no more', async () => {
    kybProvider.override({
      openCase: () =>
        Promise.reject(
          new ProviderError({
            code: 'PROVIDER_REJECTED',
            retryable: false,
            provider: 'kyb',
          })
        ),
      getCase: () => Promise.reject(new Error('not called')),
    })
    const dana = await h.customer()
    await b.submit(dana)
    await h.work()
    const view = await b.view(dana)
    expect(view.status).toBe('expired')
    expect(view.application?.expiryReason).toBe('checks_not_finished')
    expect(JSON.stringify(view)).not.toMatch(/PROVIDER|30 days/)
  })
})

describe('the names of a business and its people', () => {
  it('are in the two tables and nowhere else', async () => {
    const names = [
      ...Object.values(SANDBOX_COMPANIES).flatMap((company) => [
        company.legalName,
        company.registeredAddress,
        company.registrationNumber,
      ]),
      ...Object.values(SANDBOX_PEOPLE).map(({ name }) => name),
      // And of everyone who signed in: the applicants. Their accounts
      // are in the memory of the test, so no table of users holds them
      ...(await h.memory.adapter.users.list(t.db, { limit: 1_000 })).map(
        ({ name }) => name
      ),
    ]
    expect(names).toContain('Visitor 4821')
    // Everything above has run: drafts, sendings, refusals, decisions
    // and an outage. Every table is read whole but the two.
    const { rows: tables } = await t.db.execute<{ name: string }>(sql`
      SELECT table_name AS name FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
    `)
    const holding: string[] = []
    for (const { name } of tables) {
      const { rows } = await t.db.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM ${sql.identifier(name)} r
         WHERE r::text ~ ${names.join('|')}
      `)
      if (rows[0].n > 0) holding.push(name)
    }
    expect(holding.sort()).toEqual(['kyb_parties', 'kyb_sendings'])

    // The tables this is about did hold rows to look through
    for (const [table, column, value] of [
      [auditLog, auditLog.entityType, 'kyb_application'],
      [outboxEvents, outboxEvents.aggregateType, 'kyb_application'],
      [stateTransitions, stateTransitions.aggregateType, 'kyb_application'],
      [mockProviderRecords, mockProviderRecords.kind, 'kyb'],
    ] as const) {
      expect(
        (await t.db.select({ x: column }).from(table).where(eq(column, value)))
          .length
      ).toBeGreaterThan(0)
    }
    expect(
      (
        await t.db
          .select({ id: idempotencyRecords.key })
          .from(idempotencyRecords)
          .where(
            inArray(idempotencyRecords.namespace, [
              'submitBusiness',
              'saveBusinessDraft',
              'decideKybApplication',
            ])
          )
      ).length
    ).toBeGreaterThan(0)
  })
})

it('names no business for a person', async () => {
  const sam = await h.customer()
  expect(await businessNameOf(t.db, sam.customer)).toBeNull()
})
