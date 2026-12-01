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

/** Every case the gate can meet: state, role, whose it is, its age. */
const cases = CONVERSION_STATES.flatMap((state) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].flatMap((own) =>
      [false, true].map((past) => ({ state, role, own, past }) as const)
    )
  )
)

/** The answer the rules give, written out apart from the function. */
function expected(
  state: ConversionState,
  permissions: readonly Permission[],
  own: boolean,
  past: boolean
): ConversionGateReason | null {
  if (state !== 'submitted') return 'CONVERSION_NOT_SUBMITTED'
  if (!past) return 'CONVERSION_STILL_POLLED'
  if (!permissions.includes('ops:orders:resolve')) {
    return 'CONVERSION_RESOLVE_NOT_PERMITTED'
  }
  if (own) return 'CONVERSION_OWN_CUSTOMER'
  return null
}

describe('conversionOpsGate: the whole matrix', () => {
  it('covers every state, role, both sides of the own rule and the age', () => {
    expect(cases).toHaveLength(
      CONVERSION_STATES.length * (ROLES.length + 1) * 4
    )
  })

  it.each(cases)(
    'a conversion that is $state, role $role, own: $own, past its age: $past',
    ({ state, role, own, past }) => {
      const permissions = role ? permissionsFor([role]) : []
      const input = {
        conversion: { state, pollingSince: pollingSince(past) },
        now: NOW,
        permissions,
        actorId: ACTOR,
        customerUserId: own ? ACTOR : CUSTOMER,
      }
      const gate = conversionOpsGate(input)

      expect(Object.keys(gate)).toEqual([...CONVERSION_OPS_ACTIONS])
      const reason = expected(state, permissions, own, past)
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
        now: NOW,
        permissions: permissionsFor(['ops_admin']),
        actorId: ACTOR,
        customerUserId: CUSTOMER,
      }).pollAgain
    ).toEqual({
      allowed: false,
      reason: 'CONVERSION_STILL_POLLED',
      message: 'Polling of this conversion has not started.',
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

describe('the order of the rules', () => {
  it('names a conversion that is not submitted first, whoever asks', () => {
    for (const state of ['locked', 'confirmed', 'failed'] as const) {
      const gate = conversionOpsGate({
        conversion: { state, pollingSince: pollingSince(true) },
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
      'CONVERSION_STILL_POLLED',
      'CONVERSION_RESOLVE_NOT_PERMITTED',
      'CONVERSION_OWN_CUSTOMER',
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
