import { describe, expect, it } from 'vitest'

import { permissionsFor, type Permission } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import {
  HOLD_DECIDE_PERMISSION,
  HOLD_GATE_REASONS,
  holdActionGate,
  holdGateMessage,
  type HoldGateReason,
} from './gate'
import { HOLD_ACTIONS, HOLD_ERROR_CODES, HOLD_STATES } from './holds'

const ACTOR = 'user_riley'
const CUSTOMER = 'user_jordan'

/** Every case the gate can meet: a state, a role, and whose hold it is. */
const cases = HOLD_STATES.flatMap((state) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].map((own) => ({ state, role, own }) as const)
  )
)

/** The answer the rules give, written out apart from the function. */
function expected(
  state: (typeof HOLD_STATES)[number],
  permissions: readonly Permission[],
  own: boolean
): HoldGateReason | null {
  if (state !== 'open') return 'HOLD_DECIDED'
  if (!permissions.includes('ops:holds:decide')) {
    return 'HOLD_DECIDE_NOT_PERMITTED'
  }
  if (own) return 'HOLD_OWN_CUSTOMER'
  return null
}

describe('holdActionGate: the whole matrix', () => {
  it('covers every state, every role and both sides of the own rule', () => {
    expect(cases).toHaveLength(HOLD_STATES.length * (ROLES.length + 1) * 2)
  })

  it.each(cases)(
    'a hold that is $state, a caller with role $role, own: $own',
    ({ state, role, own }) => {
      const permissions = role ? permissionsFor([role]) : []
      const gate = holdActionGate({
        hold: { state },
        permissions,
        actorId: ACTOR,
        customerUserId: own ? ACTOR : CUSTOMER,
      })

      expect(Object.keys(gate).sort()).toEqual([...HOLD_ACTIONS].sort())
      const reason = expected(state, permissions, own)
      for (const action of HOLD_ACTIONS) {
        if (reason === null) {
          expect(gate[action]).toEqual({ allowed: true })
        } else {
          expect(gate[action]).toEqual({
            allowed: false,
            reason,
            message: holdGateMessage(reason, state),
          })
        }
      }
    }
  )

  it('opens an open hold to a reviewer and an admin, and to nobody else', () => {
    const allowed = ROLES.filter(
      (role) =>
        holdActionGate({
          hold: { state: 'open' },
          permissions: permissionsFor([role]),
          actorId: ACTOR,
          customerUserId: CUSTOMER,
        }).release.allowed
    )
    expect(allowed).toEqual(['ops_reviewer', 'ops_admin'])
  })
})

describe('the order of the rules', () => {
  it('names a decided hold first, whoever asks', () => {
    for (const state of ['released', 'rejected'] as const) {
      const gate = holdActionGate({
        hold: { state },
        permissions: [],
        actorId: CUSTOMER,
        customerUserId: CUSTOMER,
      })
      expect(gate.reject).toMatchObject({ reason: 'HOLD_DECIDED' })
    }
  })

  it('names a missing permission before the own rule', () => {
    const gate = holdActionGate({
      hold: { state: 'open' },
      permissions: permissionsFor(['auditor']),
      actorId: CUSTOMER,
      customerUserId: CUSTOMER,
    })
    expect(gate.release).toMatchObject({
      reason: 'HOLD_DECIDE_NOT_PERMITTED',
    })
  })

  it('stops a reviewer at a hold of their own', () => {
    const gate = holdActionGate({
      hold: { state: 'open' },
      permissions: [HOLD_DECIDE_PERMISSION],
      actorId: CUSTOMER,
      customerUserId: CUSTOMER,
    })
    expect(gate.release).toMatchObject({ reason: 'HOLD_OWN_CUSTOMER' })
    expect(gate.reject).toMatchObject({ reason: 'HOLD_OWN_CUSTOMER' })
  })
})

describe('the reasons', () => {
  it('are reason codes, and use the codes the API answers with', () => {
    expect(HOLD_GATE_REASONS).toEqual([
      'HOLD_DECIDED',
      'HOLD_DECIDE_NOT_PERMITTED',
      'HOLD_OWN_CUSTOMER',
      'DEMO_OTHER_TOUR',
    ])
    for (const reason of HOLD_GATE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
    }
    expect(HOLD_GATE_REASONS).toContain(HOLD_ERROR_CODES.decided)
    expect(HOLD_GATE_REASONS).toContain(HOLD_ERROR_CODES.own_customer)
  })

  it('each have one short sentence, in plain words', () => {
    for (const reason of HOLD_GATE_REASONS) {
      for (const state of HOLD_STATES) {
        const message = holdGateMessage(reason, state)
        expect(message).toMatch(/^[A-Z].*\.$/)
        expect(message.length).toBeLessThan(100)
        expect(message).not.toMatch(/[\u2013\u2014]/)
        expect(message).not.toContain(reason)
      }
    }
  })

  it('say which way a decided hold went', () => {
    expect(holdGateMessage('HOLD_DECIDED', 'released')).toContain('released')
    expect(holdGateMessage('HOLD_DECIDED', 'rejected')).toContain('rejected')
  })
})
