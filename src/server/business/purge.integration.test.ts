import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { UNTOUCHED_DEADLINE_MS } from '~domain/business/application'
import { kybParties, kybSendings, stateTransitions } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  businessSteps,
  DETAILS,
  type BusinessSteps,
} from '~test/support/business'
import {
  onboardingHarness,
  type Caller,
  type OnboardingHarness,
} from '~test/support/onboarding'

import { purgeBusinessApplications } from './purge'

let t: TestDb
let h: OnboardingHarness
let b: BusinessSteps
let riley: Caller

beforeAll(async () => {
  t = await createTestDb()
  h = onboardingHarness(t)
  b = businessSteps(t, h)
  riley = await h.person(['ops_reviewer'])
})
afterAll(async () => {
  h.close()
  await t.close()
})

const RETENTION_DAYS = 1827
/**
 * Two of the tests work for 8 and 14 seconds: once years have passed, a run of
 * background work goes over them. On a busy machine that is several times as
 * long.
 */
const YEARS = { timeout: 120_000 }
const DAY = 24 * 60 * 60
const purge = () => purgeBusinessApplications(t.db, h.now(), RETENTION_DAYS)
const peopleOf = (id: string) =>
  t.db.select().from(kybParties).where(eq(kybParties.applicationId, id))

const companiesOf = async (id: string) =>
  (
    await t.db
      .select({ name: kybSendings.legalName })
      .from(kybSendings)
      .where(eq(kybSendings.applicationId, id))
      .orderBy(kybSendings.submission)
  ).map(({ name }) => name)

const reject = (id: string) =>
  b.decide(riley, id, { decision: 'reject', reason: 'OWNERSHIP_UNCLEAR' })

describe('purgeBusinessApplications', () => {
  it('empties an expired draft at once, and leaves a draft alone', async () => {
    const dana = await h.customer()
    const saved = await h.call('saveBusinessDraft', dana, { body: DETAILS })
    const { applicationId } = await saved.json()
    expect(await purge()).toBe(0)

    h.advance(UNTOUCHED_DEADLINE_MS / 1000 + 1)
    await h.work()
    expect((await b.row(applicationId)).state).toBe('expired')
    expect(await purge()).toBe(1)
    expect(await b.row(applicationId)).toMatchObject({
      state: 'expired',
      purgedAt: h.now(),
    })
    expect(await peopleOf(applicationId)).toEqual([])
    expect(await companiesOf(applicationId)).toEqual([])
    // Once, and the page still reads
    expect(await purge()).toBe(0)
    expect((await b.view(dana)).application).toMatchObject({
      company: null,
      people: [],
    })
  })

  it('keeps a rejected application for its time and then removes the names, not the record', async () => {
    const dana = await h.customer()
    const { id } = await b.toReview(dana)
    await reject(id)
    h.advance(RETENTION_DAYS * DAY - 60)
    expect(await purge()).toBe(0)
    expect(await peopleOf(id)).toHaveLength(2)

    h.advance(120)
    expect(await purge()).toBe(1)
    expect(await peopleOf(id)).toEqual([])
    expect(await b.row(id)).toMatchObject({
      state: 'rejected',
      decisionReason: 'OWNERSHIP_UNCLEAR',
    })
    expect(
      await t.db
        .select()
        .from(stateTransitions)
        .where(eq(stateTransitions.aggregateId, id))
    ).not.toHaveLength(0)
    // Staff still open it
    expect((await b.detail(riley, id)).application.company).toBeNull()
  })

  it(
    'takes the company of every sending, and a draft that was never sent',
    YEARS,
    async () => {
      const dana = await h.customer()
      const { id } = await b.toReview(dana, {
        ...DETAILS,
        company: 'example_studio',
      })
      const ask = () =>
        b.decide(riley, id, {
          decision: 'request_changes',
          reason: 'CHECK_COMPANY',
        })
      await ask()
      await b.toReview(dana)
      await ask()
      await h.call('saveBusinessDraft', dana, {
        body: { ...DETAILS, company: 'example_freight' },
      })
      expect(await companiesOf(id)).toEqual([
        'Example Studio Ltd',
        'Example Bakery Lda',
        'Example Freight GmbH',
      ])
      h.advance(UNTOUCHED_DEADLINE_MS / 1000 + 1)
      await h.work()
      expect((await b.row(id)).state).toBe('expired')
      h.advance(RETENTION_DAYS * DAY + 60)
      await purge()
      expect(await companiesOf(id)).toEqual([])
      expect(await peopleOf(id)).toEqual([])
    }
  )

  it(
    'leaves every record of a business that was verified in the end',
    YEARS,
    async () => {
      const dana = await h.customer()
      const first = await b.toReview(dana)
      await reject(first.id)
      const second = await b.toReview(dana)
      await b.decide(riley, second.id, { decision: 'approve' })
      h.advance(2 * RETENTION_DAYS * DAY)
      expect(await purge()).toBe(0)
      expect(await companiesOf(first.id)).toEqual(['Example Bakery Lda'])
      expect(await peopleOf(second.id)).toHaveLength(2)
    }
  )
})
