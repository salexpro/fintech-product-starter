import { describe, expect, it } from 'vitest'

import { TIMELINE_TONES as KIT_TONES } from '@acme/ui/Timeline'
import {
  isTimelineTone,
  TIMELINE_TONES,
  type TimelineDescription,
} from '~domain/shared/timeline'
import { timelineEntrySchema } from '~server/http/contracts/shared'

import type { StateTransition } from './record'
import { toTimeline } from './timeline'

let nextId = 0n

/** A row of the transitions log, as timelineOf returns it. */
function move(patch: Partial<StateTransition> = {}): StateTransition {
  nextId += 1n
  return {
    id: nextId,
    aggregateType: 'transfer',
    aggregateId: 'tr_1',
    fromState: null,
    toState: 'pending',
    reason: null,
    detail: {},
    actorType: 'user',
    actorId: 'user_jordan',
    requestId: 'req_abc12345',
    createdAt: new Date('2026-03-01T10:00:00.000Z'),
    ...patch,
  }
}

/**
 * What a transfers flow might say about its states. The state it gives
 * is the one the customer is shown, not the one the product keeps.
 */
const words: Record<string, TimelineDescription> = {
  pending: { state: 'processing', title: 'Withdrawal requested', tone: 'done' },
  held: {
    state: 'in_review',
    title: 'In review',
    description: 'We are taking a closer look.',
    tone: 'attention',
  },
  submitted: {
    state: 'processing',
    title: 'Sent to the bank',
    tone: 'current',
  },
  settled: { state: 'completed', title: 'Arrived', tone: 'done' },
  rejected: { state: 'failed', title: 'Not completed', tone: 'failed' },
  failed: { state: 'failed', title: 'Returned by the bank', tone: 'failed' },
}
const describeMove = (transition: StateTransition) =>
  words[transition.toState] ?? null

describe('the tones', () => {
  it('are the five the kit draws, in the same order', () => {
    expect(TIMELINE_TONES).toEqual(KIT_TONES)
    expect(TIMELINE_TONES).toEqual([
      'done',
      'current',
      'upcoming',
      'failed',
      'attention',
    ])
  })

  it('tell a tone from any other value', () => {
    expect(isTimelineTone('attention')).toBe(true)
    for (const value of ['warning', 'Done', '', null, undefined, 1]) {
      expect(isTimelineTone(value)).toBe(false)
    }
  })
})

describe('toTimeline', () => {
  it('writes one entry per move, oldest first, in the words of the flow', () => {
    const transitions = [
      move({ id: 10n }),
      move({
        id: 11n,
        fromState: 'pending',
        toState: 'held',
        createdAt: new Date('2026-03-01T10:00:05.000Z'),
      }),
      move({
        id: 12n,
        fromState: 'held',
        toState: 'submitted',
        createdAt: new Date('2026-03-01T11:30:00.000Z'),
      }),
    ]

    expect(toTimeline(transitions, describeMove)).toEqual([
      {
        id: '10',
        state: 'processing',
        at: '2026-03-01T10:00:00.000Z',
        title: 'Withdrawal requested',
        tone: 'done',
      },
      {
        id: '11',
        state: 'in_review',
        at: '2026-03-01T10:00:05.000Z',
        title: 'In review',
        description: 'We are taking a closer look.',
        tone: 'attention',
      },
      {
        id: '12',
        state: 'processing',
        at: '2026-03-01T11:30:00.000Z',
        title: 'Sent to the bank',
        tone: 'current',
      },
    ])
  })

  it('leaves out a move its describe answers null for', () => {
    const transitions = [
      move(),
      // A retry: nothing the customer needs to hear about
      move({ fromState: 'submitted', toState: 'submitted' }),
      move({ fromState: 'submitted', toState: 'settled' }),
    ]
    const timeline = toTimeline(transitions, (transition) =>
      transition.fromState === transition.toState
        ? null
        : describeMove(transition)
    )
    expect(timeline.map((entry) => entry.title)).toEqual([
      'Withdrawal requested',
      'Arrived',
    ])
  })

  it('writes the state the flow shows, never the state the product keeps', () => {
    const timeline = toTimeline(
      [
        move(),
        move({ fromState: 'pending', toState: 'held' }),
        move({ fromState: 'held', toState: 'rejected' }),
      ],
      describeMove
    )
    expect(timeline.map((entry) => entry.state)).toEqual([
      'processing',
      'in_review',
      'failed',
    ])
    const text = JSON.stringify(timeline)
    for (const kept of ['pending', 'held', 'rejected']) {
      expect(text).not.toContain(`"${kept}"`)
    }
  })

  it('leaves out a state the flow has no words for yet', () => {
    const timeline = toTimeline(
      [move(), move({ toState: 'a_state_added_last_week' })],
      describeMove
    )
    expect(timeline).toHaveLength(1)
  })

  it('carries nothing of the row but its id, its state and its time', () => {
    const [entry] = toTimeline(
      [
        move({
          toState: 'held',
          reason: 'SCREENING_RULE_17',
          detail: { rule: 'amount_over_limit', provider: { ref: 'mock_1' } },
          actorType: 'operator',
          actorId: 'op_morgan',
          requestId: 'req_internal_1',
        }),
      ],
      describeMove
    )

    expect(Object.keys(entry).sort()).toEqual([
      'at',
      'description',
      'id',
      'state',
      'title',
      'tone',
    ])
    const text = JSON.stringify(entry)
    for (const internal of [
      'SCREENING_RULE_17',
      'amount_over_limit',
      'mock_1',
      'op_morgan',
      'operator',
      'req_internal_1',
      'tr_1',
    ]) {
      expect(text).not.toContain(internal)
    }
  })

  it('drops whatever else a describe hands back', () => {
    const careless = (transition: StateTransition) =>
      ({
        // The whole row, spread by mistake
        ...transition,
        state: 'processing',
        title: 'In review',
        tone: 'attention',
      }) as unknown as TimelineDescription

    const [entry] = toTimeline(
      [move({ reason: 'SCREENING_RULE_17', actorId: 'op_morgan' })],
      careless
    )
    expect(entry).toEqual({
      id: expect.any(String),
      state: 'processing',
      at: '2026-03-01T10:00:00.000Z',
      title: 'In review',
      tone: 'attention',
    })
  })

  it('shows a reason only when the flow puts it into its own words', () => {
    const [entry] = toTimeline(
      [move({ toState: 'failed', reason: 'PROVIDER_REJECTED' })],
      (transition) => ({
        state: 'failed',
        title: 'Returned by the bank',
        description:
          transition.reason === 'PROVIDER_REJECTED'
            ? 'The bank did not accept the transfer.'
            : undefined,
        tone: 'failed',
      })
    )
    expect(entry.description).toBe('The bank did not accept the transfer.')
    expect(JSON.stringify(entry)).not.toContain('PROVIDER_REJECTED')
  })

  it('leaves the description out when there is none', () => {
    const [entry] = toTimeline([move()], () => ({
      state: 'processing',
      title: 'Requested',
      description: '',
      tone: 'done',
    }))
    expect('description' in entry).toBe(false)
  })

  it('hands describe the whole row to decide with', () => {
    const transition = move({ reason: 'SCREENING_HOLD', detail: { n: 1 } })
    const seen: StateTransition[] = []
    toTimeline([transition], (row) => {
      seen.push(row)
      return null
    })
    expect(seen).toEqual([transition])
  })

  it('is empty for a record that never moved', () => {
    expect(toTimeline([], describeMove)).toEqual([])
  })

  it('gives entries the API schema accepts, with ids past what a float holds', () => {
    const timeline = toTimeline(
      [move({ id: 9_007_199_254_740_993n }), move({ toState: 'settled' })],
      describeMove
    )
    for (const entry of timeline) {
      expect(timelineEntrySchema.parse(entry)).toEqual(entry)
    }
    expect(timeline[0].id).toBe('9007199254740993')
  })
})

describe('timelineEntrySchema', () => {
  const entry = {
    id: '1',
    state: 'pending',
    at: '2026-03-01T10:00:00.000Z',
    title: 'Requested',
    tone: 'done',
  }

  it('takes an entry with and without a description', () => {
    expect(timelineEntrySchema.parse(entry)).toEqual(entry)
    expect(
      timelineEntrySchema.parse({ ...entry, description: 'From your bank.' })
    ).toEqual({ ...entry, description: 'From your bank.' })
  })

  it('drops a field it does not list', () => {
    expect(
      timelineEntrySchema.parse({ ...entry, actorId: 'op_morgan' })
    ).toEqual(entry)
  })

  it.each([
    ['a tone it does not know', { tone: 'warning' }],
    ['a time that is not an ISO date-time', { at: 'yesterday' }],
    ['a date without a time', { at: '2026-03-01' }],
    ['no title', { title: undefined }],
  ])('refuses %s', (_, patch) => {
    expect(timelineEntrySchema.safeParse({ ...entry, ...patch }).success).toBe(
      false
    )
  })
})
