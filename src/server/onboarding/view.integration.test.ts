import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  onboardingHarness,
  type OnboardingHarness,
} from '~test/support/onboarding'

import { onboardingViewOf } from './view'

// What the customer is shown is read from two places: the application
// and its moves. A move that commits between the two reads must not
// give a card that contradicts its own timeline. This file has a
// database of its own, since it locks a table.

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits until another connection of this database waits for a lock. */
async function untilSomeoneWaits() {
  for (let tries = 0; tries < 200; tries += 1) {
    const { rows } = await t.pool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`
    )
    if (rows[0].waiting > 0) return
    await sleep(25)
  }
  throw new Error('Nobody waited for the lock')
}

describe('onboardingViewOf', () => {
  it('reads the application and its moves at one moment', async () => {
    const sam = await h.customer()
    const { application } = await h.submit(sam)
    const id = application!.id
    expect(application!.state).toBe('hosted_check')

    // Another connection holds the moves, so the read stops between
    // the application and its timeline
    const mover = await t.pool.connect()
    try {
      await mover.query('BEGIN')
      await mover.query('LOCK TABLE state_transitions IN ACCESS EXCLUSIVE MODE')
      const reading = onboardingViewOf(t.db, sam.customer)
      await untilSomeoneWaits()

      // Meanwhile the person finishes the check, and that commits
      await mover.query(
        `UPDATE kyc_applications SET state = 'checking' WHERE id = $1`,
        [id]
      )
      await mover.query(
        `INSERT INTO state_transitions
           (aggregate_type, aggregate_id, from_state, to_state, actor_type)
         VALUES ('kyc_application', $1, 'hosted_check', 'checking', 'system')`,
        [id]
      )
      await mover.query('COMMIT')

      const view = await reading
      // The card and the last step of its timeline tell one story
      expect(view.application?.state).toBe('hosted_check')
      expect(view.status).toBe('in_progress')
      expect(view.timeline.at(-1)).toMatchObject({
        state: 'in_progress',
        title: 'Identity check opened',
      })
    } finally {
      mover.release()
    }
    // The move did commit; the read only did not see half of it
    expect((await onboardingViewOf(t.db, sam.customer)).status).toBe(
      'being_checked'
    )
  })
})
