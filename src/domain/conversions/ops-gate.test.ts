import { describe, expect, it } from 'vitest'

import { permissionsFor, type Permission } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import {
  CONVERSION_POLLING_MAX_AGE_MS,
  CONVERSION_STATES,
  type ConversionState,
} from './conversion'
import {
  CONVERSION_GATE_REASONS,
  CONVERSION_OPS_ACTIONS,
  CONVERSION_OPS_ERROR_CODES,
  CONVERSION_POLL_NOTE_LABELS,
  CONVERSION_POLL_NOTES,
  conversionGateMessage,
  conversionOpsGate,
  conversionPollingEndsAt,
  isPastConversionPolling,
  type ConversionGateReason,
} from './ops-gate'

const ACTOR = 'user_morgan'
const CUSTOMER = 'user_jordan'
const NOW = new Date('2026-03-10T12:00:00.000Z')

/** Polled long enough that the sweeper has stopped, or not. */
const pollingSince = (past: boolean) =>
  new Date(NOW.getTime() - CONVERSION_POLLING_MAX_AGE_MS + (past ? 0 : 60_000))

/** What the outbox holds for the conversion. */
const EVENTS = {
  none: { dead: false, unfinished: false },
  running: { dead: false, unfinished: true },
  dead: { dead: true, unfinished: true },
} as const
type Events = keyof typeof EVENTS
const NONE = EVENTS.none

/**
 * Every case the gate can meet: state, role, whose it is, its age and
 * its outbox events.
 */
const cases = CONVERSION_STATES.flatMap((state) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].flatMap((own) =>
      [false, true].flatMap((past) =>
        (Object.keys(EVENTS) as Events[]).map(
          (events) => ({ state, role, own, past, events }) as const
        )
      )
    )
  )
)

/** The answer the rules give, written out apart from the function. */
function expected(
  state: ConversionState,
  permissions: readonly Permission[],
  own: boolean,
  past: boolean,
  events: Events
): ConversionGateReason | null {
  if (state !== 'submitted') return 'CONVERSION_NOT_SUBMITTED'
  if (events === 'dead') return 'CONVERSION_HELD_BACK'
  if (events === 'running') return 'CONVERSION_CHECK_RUNNING'
  if (!past) return 'CONVERSION_STILL_POLLED'
  if (!permissions.includes('ops:orders:resolve')) {
    return 'CONVERSION_RESOLVE_NOT_PERMITTED'
  }
  if (own) return 'CONVERSION_OWN_CUSTOMER'
  return null
}

describe('conversionOpsGate: the whole matrix', () => {
  it('covers every state, role, both sides of the own rule, the age and the events', () => {
    expect(cases).toHaveLength(
      CONVERSION_STATES.length * (ROLES.length + 1) * 4 * 3
    )
  })

  it.each(cases)(
    'a conversion that is $state, role $role, own: $own, past its age: $past, events: $events',
    ({ state, role, own, past, events }) => {
      const permissions = role ? permissionsFor([role]) : []
      const input = {
        conversion: { state, pollingSince: pollingSince(past) },
        events: EVENTS[events],
        now: NOW,
        permissions,
        actorId: ACTOR,
        customerUserId: own ? ACTOR : CUSTOMER,
      }
      const gate = conversionOpsGate(input)

      expect(Object.keys(gate)).toEqual([...CONVERSION_OPS_ACTIONS])
      const reason = expected(state, permissions, own, past, events)
      expect(gate.pollAgain).toEqual(
        reason === null
          ? { allowed: true }
          : {
              allowed: false,
              reason,
              message: conversionGateMessage(reason, input),
            }
      )
    }
  )

  it('opens a stuck conversion to an admin, and to nobody else', () => {
    const open = ROLES.filter(
      (role) =>
        conversionOpsGate({
          conversion: { state: 'submitted', pollingSince: pollingSince(true) },
          events: NONE,
          now: NOW,
          permissions: permissionsFor([role]),
          actorId: ACTOR,
          customerUserId: CUSTOMER,
        }).pollAgain.allowed
    )
    expect(open).toEqual(['ops_admin'])
  })
})

describe('the polling age', () => {
  it('is counted from polling_since, and is past at the moment the sweeper stops', () => {
    const since = new Date(NOW.getTime() - CONVERSION_POLLING_MAX_AGE_MS)
    expect(conversionPollingEndsAt({ pollingSince: since })).toEqual(NOW)
    expect(isPastConversionPolling({ pollingSince: since }, NOW)).toBe(true)
    expect(
      isPastConversionPolling(
        { pollingSince: since },
        new Date(NOW.getTime() - 1)
      )
    ).toBe(false)
  })

  it('has not started without polling_since, and never ends then', () => {
    expect(conversionPollingEndsAt({ pollingSince: null })).toBeNull()
    expect(isPastConversionPolling({ pollingSince: null }, NOW)).toBe(false)
    expect(
      conversionOpsGate({
        conversion: { state: 'submitted', pollingSince: null },
        events: NONE,
        now: NOW,
        permissions: permissionsFor(['ops_admin']),
        actorId: ACTOR,
        customerUserId: CUSTOMER,
      }).pollAgain
    ).toEqual({
      allowed: false,
      reason: 'CONVERSION_STILL_POLLED',
      message: 'The issuer has not been asked about this conversion yet.',
    })
  })

  it('says how long the sweeper has left', () => {
    expect(
      conversionGateMessage('CONVERSION_STILL_POLLED', {
        conversion: {
          state: 'submitted',
          pollingSince: new Date(NOW.getTime() - 90 * 60_000),
        },
        now: NOW,
      })
    ).toBe(
      'The issuer is still asked about this conversion. That stops in 22 hours 30 minutes.'
    )
  })
})

describe('the outbox events of the conversion', () => {
  // A poll waits behind every unfinished event of its conversion, so a
  // poll queued now would never run behind a dead one, and would run
  // right after one that is still being tried
  it('refuses while an event is dead, and says to requeue it, before the age', () => {
    for (const past of [false, true]) {
      expect(
        conversionOpsGate({
          conversion: { state: 'submitted', pollingSince: pollingSince(past) },
          events: EVENTS.dead,
          now: NOW,
          permissions: permissionsFor(['ops_admin']),
          actorId: ACTOR,
          customerUserId: CUSTOMER,
        }).pollAgain
      ).toEqual({
        allowed: false,
        reason: 'CONVERSION_HELD_BACK',
        message:
          'A dead event holds this conversion back. Requeue its event from the outbox first.',
      })
    }
  })

  it('refuses while an event is still being tried, and says to wait', () => {
    expect(
      conversionOpsGate({
        conversion: { state: 'submitted', pollingSince: pollingSince(true) },
        events: EVENTS.running,
        now: NOW,
        permissions: permissionsFor(['ops_admin']),
        actorId: ACTOR,
        customerUserId: CUSTOMER,
      }).pollAgain
    ).toMatchObject({
      reason: 'CONVERSION_CHECK_RUNNING',
      message:
        'A check of this conversion is still running. Wait for it to end.',
    })
  })
})

describe('the order of the rules', () => {
  it('names a conversion that is not submitted first, whoever asks', () => {
    for (const state of ['locked', 'confirmed', 'failed'] as const) {
      const gate = conversionOpsGate({
        conversion: { state, pollingSince: pollingSince(true) },
        events: NONE,
        now: NOW,
        permissions: [],
        actorId: CUSTOMER,
        customerUserId: CUSTOMER,
      })
      expect(gate.pollAgain).toMatchObject({
        reason: 'CONVERSION_NOT_SUBMITTED',
      })
    }
  })

  it('names a missing permission before the own rule', () => {
    const gate = conversionOpsGate({
      conversion: { state: 'submitted', pollingSince: pollingSince(true) },
      events: NONE,
      now: NOW,
      permissions: permissionsFor(['auditor']),
      actorId: CUSTOMER,
      customerUserId: CUSTOMER,
    })
    expect(gate.pollAgain).toMatchObject({
      reason: 'CONVERSION_RESOLVE_NOT_PERMITTED',
    })
  })
})

describe('the reasons and the notes', () => {
  it('are reason codes, and use the codes the API answers with', () => {
    expect(CONVERSION_GATE_REASONS).toEqual([
      'CONVERSION_NOT_SUBMITTED',
      'CONVERSION_HELD_BACK',
      'CONVERSION_CHECK_RUNNING',
      'CONVERSION_STILL_POLLED',
      'CONVERSION_RESOLVE_NOT_PERMITTED',
      'CONVERSION_OWN_CUSTOMER',
      'DEMO_OTHER_TOUR',
    ])
    for (const reason of CONVERSION_GATE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
    }
    for (const code of Object.values(CONVERSION_OPS_ERROR_CODES)) {
      expect(CONVERSION_GATE_REASONS).toContain(code)
    }
  })

  it('each have one short sentence, in plain words', () => {
    for (const reason of CONVERSION_GATE_REASONS) {
      for (const state of CONVERSION_STATES) {
        for (const past of [false, true]) {
          const message = conversionGateMessage(reason, {
            conversion: { state, pollingSince: pollingSince(past) },
            now: NOW,
          })
          expect(message).toMatch(/^[A-Z].*\.$/)
          expect(message.length).toBeLessThan(100)
          expect(message).not.toMatch(/[–—]/)
          expect(message).not.toContain(reason)
        }
      }
    }
  })

  it('give each note a label, and keep the notes reason codes', () => {
    for (const note of CONVERSION_POLL_NOTES) {
      expect(isReasonCode(note), note).toBe(true)
      expect(CONVERSION_POLL_NOTE_LABELS[note]).toMatch(/^[A-Z][^.]*$/)
    }
  })
})
