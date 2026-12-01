import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  APPLICATION_AGGREGATE,
  CHECK_DEADLINE_MS,
} from '~domain/onboarding/application'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { kycApplications, outboxEvents } from '~server/db/schema'
import { requeueDead } from '~server/outbox/requeue'
import { ProviderError } from '~server/providers'
import { kycProvider, type KycPort } from '~server/providers/kyc'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  ANSWERS,
  onboardingHarness,
  type OnboardingHarness,
} from '~test/support/onboarding'

import { onboardingCheckSweeper } from './sweeper'

// The seven-day deadline of an identity check, kept by the sweeper
// itself. A handler does not run while an event of the application is
// held, so a deadline kept only there would never fire. This file has
// a database of its own, so the stuck counts are this file's alone.

let t: TestDb
let h: OnboardingHarness

beforeAll(async () => {
  t = await createTestDb()
  h = onboardingHarness(t)
})

afterAll(async () => {
  h.close()
  await t.close()
})

afterEach(() => kycProvider.override(undefined))

const sweep = () =>
  onboardingCheckSweeper.run(t.db, { now: h.now(), budgetMs: 5_000 })

const rowOf = async (id: string) =>
  (
    await t.db.select().from(kycApplications).where(eq(kycApplications.id, id))
  )[0]

const eventsOf = (id: string) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, APPLICATION_AGGREGATE),
        eq(outboxEvents.aggregateId, id)
      )
    )
    .orderBy(outboxEvents.id)

/** Marks the last event of an application dead, as the outbox would. */
async function killLastEvent(id: string) {
  const last = (await eventsOf(id)).at(-1)!
  await t.db
    .update(outboxEvents)
    .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
    .where(eq(outboxEvents.id, last.id))
  return last
}

const pastDeadline = () => h.advance(CHECK_DEADLINE_MS / 1000 + 1)

/** A provider that is never done deciding. */
const undecided: KycPort = {
  createSession: () => Promise.reject(new Error('not called')),
  getResult: async () => ({ status: 'pending', waitingFor: 'provider' }),
}

describe('the seven-day deadline of a check', () => {
  it('is kept by the sweeper itself, without asking the provider again', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    const id = application!.id
    const before = await eventsOf(id)

    pastDeadline()
    expect(await sweep()).toEqual({ handled: 1, stuck: 0 })

    expect(await rowOf(id)).toMatchObject({
      state: 'expired',
      outcomeReason: 'CHECK_TIMED_OUT',
      nextAttemptAt: null,
      decidedAt: h.now(),
    })
    // Closed here, in the sweeper's own transaction: no poll was queued
    expect(await eventsOf(id)).toHaveLength(before.length)
    expect((await h.view(sam)).status).toBe('expired')
  })

  it('leaves an overdue check held back by an event alone, and counts it as stuck', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    const id = application!.id
    // One poll is queued, and dies
    h.advance(5)
    await sweep()
    const dead = await killLastEvent(id)
    const queued = (await eventsOf(id)).length

    // Held back, and not overdue yet: left alone, and not stuck
    h.advance(60)
    expect(await sweep()).toEqual({ handled: 0, stuck: 0 })

    pastDeadline()
    expect(await sweep()).toEqual({ handled: 0, stuck: 1 })
    expect((await h.work()).stuck).toBe(1)
    // Nothing changed and nothing was queued behind the dead event
    expect(await rowOf(id)).toMatchObject({ state: 'hosted_check' })
    expect(await eventsOf(id)).toHaveLength(queued)

    // A person requeues the event, and the deadline is applied
    kycProvider.override(undecided)
    expect(
      await requeueDead(t.db, {
        eventId: dead.eventId,
        actor: { type: 'operator', id: 'op_morgan' },
      })
    ).toBe(true)
    await h.work()
    expect(await rowOf(id)).toMatchObject({
      state: 'expired',
      outcomeReason: 'CHECK_TIMED_OUT',
    })
    expect(await sweep()).toEqual({ handled: 0, stuck: 0 })
  })

  it('counts an application whose check never opened, once it is overdue', async () => {
    kycProvider.override({
      createSession: () =>
        Promise.reject(
          new ProviderError({
            code: 'PROVIDER_UNAVAILABLE',
            retryable: true,
            provider: 'kyc',
          })
        ),
      getResult: () => Promise.reject(new Error('not called')),
    })
    const sam = await h.customer()
    const sent = await h.call('submitOnboarding', sam, { body: ANSWERS })
    const { application } = await sent.json()
    await h.work()
    await killLastEvent(application.id)

    expect(await sweep()).toEqual({ handled: 0, stuck: 0 })
    pastDeadline()
    expect(await sweep()).toEqual({ handled: 0, stuck: 1 })
    expect(await rowOf(application.id)).toMatchObject({ state: 'submitted' })
  })
})
