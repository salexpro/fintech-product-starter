import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  screeningEvent,
  screeningEventPayload,
  type ScreeningResolution,
} from '~domain/compliance/screening'
import { outboxEvents } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { createTestDb, type TestDb } from '~test/setup/test-db'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

describe('the event that a hold was decided', () => {
  it('is stored once for a hold, however often and whichever way it is decided', async () => {
    const decide = (resolution: ScreeningResolution) =>
      append(
        t.db,
        screeningEvent({
          subject: { type: 'transfer', id: 'tr_dedupe' },
          holdId: 'hold_dedupe',
          resolution,
        })
      )

    const first = await decide('released')
    const again = await decide('released')
    const other = await decide('rejected')

    expect(first.appended).toBe(true)
    // The holds module reads this as "already decided"
    expect(again).toEqual({ eventId: first.eventId, appended: false })
    expect(other).toEqual({ eventId: first.eventId, appended: false })

    const rows = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, 'tr_dedupe'))
    expect(rows).toHaveLength(1)
    expect(screeningEventPayload(rows[0].payload)).toEqual({
      holdId: 'hold_dedupe',
      resolution: 'released',
    })
  })

  it('is stored for each hold of one subject', async () => {
    const decide = (holdId: string, resolution: ScreeningResolution) =>
      append(
        t.db,
        screeningEvent({
          subject: { type: 'transfer', id: 'tr_two_holds' },
          holdId,
          resolution,
        })
      )
    expect((await decide('hold_a', 'released')).appended).toBe(true)
    expect((await decide('hold_b', 'rejected')).appended).toBe(true)
  })
})
