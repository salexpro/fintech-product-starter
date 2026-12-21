import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  BUSINESS_APPLICATION_AGGREGATE,
  UNTOUCHED_DEADLINE_MS,
} from '~domain/business/application'
import { CHECK_DEADLINE_MS } from '~domain/onboarding/application'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { customers, outboxEvents } from '~server/db/schema'
import { kybProvider } from '~server/providers/kyb'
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

import { businessCheckSweeper } from './sweeper'

// The deadlines of a business application, on a clock the test moves.

let t: TestDb
let h: OnboardingHarness
let b: BusinessSteps

beforeAll(async () => {
  t = await createTestDb()
  h = onboardingHarness(t)
  b = businessSteps(t, h)
})
afterAll(async () => {
  h.close()
  await t.close()
})
afterEach(() => kybProvider.override(undefined))

const sweep = () =>
  businessCheckSweeper.run(t.db, { now: h.now(), budgetMs: 5_000 })
const verifiedAtOf = async (caller: Caller) =>
  (
    await t.db
      .select({ at: customers.verifiedAt })
      .from(customers)
      .where(eq(customers.userId, caller.userId))
  )[0].at

/** A sent application whose case is open at a provider that never answers. */
async function undecided() {
  const mock = kybProvider.get()
  kybProvider.override({
    openCase: (input) => mock.openCase(input),
    getCase: async () => ({ status: 'pending' }),
  })
  const dana = await h.customer()
  const { applicationId } = await (await b.submit(dana)).json()
  await h.work()
  expect((await b.row(applicationId)).state).toBe('checking')
  return { dana, id: applicationId as string }
}

describe('business.check', () => {
  it('closes a draft thirty days after its last change, and not after the first', async () => {
    const dana = await h.customer()
    const save = () => h.call('saveBusinessDraft', dana, { body: DETAILS })
    const { applicationId } = await (await save()).json()
    h.advance(UNTOUCHED_DEADLINE_MS / 1000 - 60)
    await save()
    h.advance(120)
    await sweep()
    expect((await b.row(applicationId)).state).toBe('draft')

    h.advance(UNTOUCHED_DEADLINE_MS / 1000)
    await sweep()
    expect(await b.row(applicationId)).toMatchObject({
      state: 'expired',
      decisionReason: 'LEFT_UNFINISHED',
      nextAttemptAt: null,
    })
    expect(await b.view(dana)).toMatchObject({
      status: 'expired',
      application: { expiryReason: 'left_unfinished' },
    })
    // And a new one may follow
    expect((await save()).status).toBe(200)
  })

  it('closes an application whose change never came, and the business stays unverified', async () => {
    const riley = await h.person(['ops_reviewer'])
    const dana = await h.customer()
    const { id } = await b.toReview(dana)
    await b.decide(riley, id, {
      decision: 'request_changes',
      reason: 'CHECK_COMPANY',
    })
    h.advance(UNTOUCHED_DEADLINE_MS / 1000 + 1)
    await sweep()
    expect((await b.row(id)).state).toBe('expired')
    expect(await verifiedAtOf(dana)).toBeNull()
  })

  it('asks again while a case is open, and gives up after seven days', async () => {
    const { dana, id } = await undecided()
    h.advance(5)
    // The sweep queues the question, and the next run asks it
    await h.work()
    await h.work()
    expect((await b.row(id)).attempt).toBe(1)
    expect((await b.row(id)).state).toBe('checking')

    h.advance(CHECK_DEADLINE_MS / 1000 + 1)
    await sweep()
    expect(await b.row(id)).toMatchObject({
      state: 'expired',
      decisionReason: 'CHECK_TIMED_OUT',
    })
    expect(await verifiedAtOf(dana)).toBeNull()
  })

  it('leaves one behind a dead event for a person, and counts it', async () => {
    const { id } = await undecided()
    h.advance(5)
    await sweep()
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(
        and(
          eq(outboxEvents.aggregateType, BUSINESS_APPLICATION_AGGREGATE),
          eq(outboxEvents.aggregateId, id),
          eq(outboxEvents.status, 'pending')
        )
      )
    h.advance(CHECK_DEADLINE_MS / 1000 + 1)
    expect((await sweep()).stuck).toBe(1)
    expect((await b.row(id)).state).toBe('checking')
  })
})
