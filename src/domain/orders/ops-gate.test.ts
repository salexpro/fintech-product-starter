import { describe, expect, it } from 'vitest'

import { permissionsFor, type Permission } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import { ORDER_POLLING_MAX_AGE_MS } from './limits'
import {
  isPastOrderPolling,
  ORDER_CANCEL_NOTE_LABELS,
  ORDER_CANCEL_NOTES,
  ORDER_GATE_REASONS,
  ORDER_OPS_ACTIONS,
  ORDER_OPS_ERROR_CODES,
  ORDER_RESOLVE_PERMISSION,
  orderGateMessage,
  orderOpsGate,
  orderPollingEndsAt,
  timeLeftText,
  type OrderGateReason,
} from './ops-gate'
import { ORDER_ERROR_CODES, ORDER_STATES, type OrderState } from './order'

const ACTOR = 'user_morgan'
const CUSTOMER = 'user_jordan'
const NOW = new Date('2026-03-10T12:00:00.000Z')

/** Placed long enough ago that the sweeper has stopped, or not. */
const placed = (past: boolean) =>
  new Date(NOW.getTime() - ORDER_POLLING_MAX_AGE_MS + (past ? 0 : 60_000))

/**
 * Every case the gate can meet: state, role, whose order, its age, and
 * whether a dead event holds it back.
 */
const cases = ORDER_STATES.flatMap((state) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].flatMap((own) =>
      [false, true].flatMap((past) =>
        [false, true].map((dead) => ({ state, role, own, past, dead }) as const)
      )
    )
  )
)

/** The answer the rules give, written out apart from the function. */
function expected(
  state: OrderState,
  permissions: readonly Permission[],
  own: boolean,
  past: boolean,
  dead: boolean
): OrderGateReason | null {
  if (!['created', 'submitted', 'partially_filled'].includes(state)) {
    return 'ORDER_NOT_OPEN'
  }
  if (state === 'created') return 'ORDER_NOT_AT_BROKER'
  if (!past && !dead) return 'ORDER_STILL_POLLED'
  if (!permissions.includes('ops:orders:resolve')) {
    return 'ORDER_RESOLVE_NOT_PERMITTED'
  }
  if (own) return 'ORDER_OWN_CUSTOMER'
  return null
}

describe('orderOpsGate: the whole matrix', () => {
  it('covers every state, role, both sides of the own rule, the age and a dead event', () => {
    expect(cases).toHaveLength(ORDER_STATES.length * (ROLES.length + 1) * 8)
  })

  it.each(cases)(
    'an order that is $state, role $role, own: $own, past its age: $past, dead event: $dead',
    ({ state, role, own, past, dead }) => {
      const permissions = role ? permissionsFor([role]) : []
      const input = {
        order: { state, createdAt: placed(past) },
        deadEvent: dead,
        now: NOW,
        permissions,
        actorId: ACTOR,
        customerUserId: own ? ACTOR : CUSTOMER,
      }
      const gate = orderOpsGate(input)

      expect(Object.keys(gate)).toEqual([...ORDER_OPS_ACTIONS])
      const reason = expected(state, permissions, own, past, dead)
      expect(gate.cancelAtBroker).toEqual(
        reason === null
          ? { allowed: true }
          : {
              allowed: false,
              reason,
              message: orderGateMessage(reason, input),
            }
      )
    }
  )

  it('opens a stuck order to an admin, and to nobody else', () => {
    const open = ROLES.filter(
      (role) =>
        orderOpsGate({
          order: { state: 'submitted', createdAt: placed(true) },
          deadEvent: false,
          now: NOW,
          permissions: permissionsFor([role]),
          actorId: ACTOR,
          customerUserId: CUSTOMER,
        }).cancelAtBroker.allowed
    )
    expect(open).toEqual(['ops_admin'])
  })

  it('opens an order whose customer is not known to be a user', () => {
    const gate = orderOpsGate({
      order: { state: 'partially_filled', createdAt: placed(true) },
      deadEvent: false,
      now: NOW,
      permissions: [ORDER_RESOLVE_PERMISSION],
      actorId: ACTOR,
      customerUserId: null,
    })
    expect(gate.cancelAtBroker).toEqual({ allowed: true })
  })
})

describe('the age of an order', () => {
  it('is past at the very moment the sweeper stops, as the sweeper counts it', () => {
    const createdAt = new Date(NOW.getTime() - ORDER_POLLING_MAX_AGE_MS)
    expect(orderPollingEndsAt({ createdAt })).toEqual(NOW)
    expect(isPastOrderPolling({ createdAt }, NOW)).toBe(true)
    expect(isPastOrderPolling({ createdAt }, new Date(NOW.getTime() - 1))).toBe(
      false
    )
  })

  it('says how long the sweeper has left', () => {
    const input = {
      order: {
        state: 'submitted' as const,
        createdAt: new Date(NOW.getTime() - 6 * 60 * 60 * 1000),
      },
      now: NOW,
    }
    expect(orderGateMessage('ORDER_STILL_POLLED', input)).toBe(
      'The broker is still asked about this order. That stops in 1 day 18 hours.'
    )
  })
})

describe('an order a dead event holds back', () => {
  // The sweeper leaves an order with an unfinished event alone, so
  // nothing asks the broker about it, whatever its age. The cancel needs
  // no event: it goes to the broker in the request.
  it('can be ended before its age', () => {
    expect(
      orderOpsGate({
        order: { state: 'submitted', createdAt: placed(false) },
        deadEvent: true,
        now: NOW,
        permissions: permissionsFor(['ops_admin']),
        actorId: ACTOR,
        customerUserId: CUSTOMER,
      }).cancelAtBroker
    ).toEqual({ allowed: true })
  })
})

describe('timeLeftText', () => {
  it.each([
    [0, 'less than a minute'],
    [59_999, 'less than a minute'],
    [60_000, '1 minute'],
    [60_001, '2 minutes'],
    [45 * 60_000, '45 minutes'],
    [60 * 60_000, '1 hour'],
    [(3 * 60 + 4) * 60_000, '3 hours 4 minutes'],
    [24 * 60 * 60_000, '1 day'],
    [(26 * 60 + 30) * 60_000, '1 day 2 hours'],
    [2 * 24 * 60 * 60_000, '2 days'],
  ])('%i ms is %s', (ms, text) => {
    expect(timeLeftText(ms)).toBe(text)
  })
})

describe('the order of the rules', () => {
  it('names an order that ended first, whoever asks', () => {
    for (const state of [
      'filled',
      'cancelled',
      'rejected',
      'expired',
    ] as const) {
      const gate = orderOpsGate({
        order: { state, createdAt: placed(false) },
        deadEvent: false,
        now: NOW,
        permissions: [],
        actorId: CUSTOMER,
        customerUserId: CUSTOMER,
      })
      expect(gate.cancelAtBroker).toMatchObject({ reason: 'ORDER_NOT_OPEN' })
    }
  })

  it('names the age before a missing permission, so a reader learns when', () => {
    const gate = orderOpsGate({
      order: { state: 'submitted', createdAt: placed(false) },
      deadEvent: false,
      now: NOW,
      permissions: permissionsFor(['auditor']),
      actorId: ACTOR,
      customerUserId: CUSTOMER,
    })
    expect(gate.cancelAtBroker).toMatchObject({ reason: 'ORDER_STILL_POLLED' })
  })

  it('names a missing permission before the own rule', () => {
    const gate = orderOpsGate({
      order: { state: 'submitted', createdAt: placed(true) },
      deadEvent: false,
      now: NOW,
      permissions: permissionsFor(['ops_reviewer']),
      actorId: CUSTOMER,
      customerUserId: CUSTOMER,
    })
    expect(gate.cancelAtBroker).toMatchObject({
      reason: 'ORDER_RESOLVE_NOT_PERMITTED',
    })
  })

  it('stops an admin at an order of their own', () => {
    const gate = orderOpsGate({
      order: { state: 'submitted', createdAt: placed(true) },
      deadEvent: false,
      now: NOW,
      permissions: permissionsFor(['ops_admin']),
      actorId: CUSTOMER,
      customerUserId: CUSTOMER,
    })
    expect(gate.cancelAtBroker).toMatchObject({ reason: 'ORDER_OWN_CUSTOMER' })
  })
})

describe('the reasons and the notes', () => {
  it('are reason codes, and use the codes the API answers with', () => {
    expect(ORDER_GATE_REASONS).toEqual([
      'ORDER_NOT_OPEN',
      'ORDER_NOT_AT_BROKER',
      'ORDER_STILL_POLLED',
      'ORDER_RESOLVE_NOT_PERMITTED',
      'ORDER_OWN_CUSTOMER',
    ])
    for (const reason of ORDER_GATE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
    }
    expect(ORDER_GATE_REASONS).toContain(ORDER_ERROR_CODES.not_open)
    for (const code of Object.values(ORDER_OPS_ERROR_CODES)) {
      expect(ORDER_GATE_REASONS).toContain(code)
    }
  })

  it('each have one short sentence, in plain words', () => {
    for (const reason of ORDER_GATE_REASONS) {
      for (const state of ORDER_STATES) {
        for (const past of [false, true]) {
          const message = orderGateMessage(reason, {
            order: { state, createdAt: placed(past) },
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

  it('say how an order that ended went', () => {
    const at = (state: OrderState) =>
      orderGateMessage('ORDER_NOT_OPEN', {
        order: { state, createdAt: placed(true) },
        now: NOW,
      })
    expect(at('filled')).toContain('filled')
    expect(at('cancelled')).toContain('cancelled')
    expect(at('rejected')).toContain('rejected')
    expect(at('expired')).toContain('expired')
  })

  it('give each note a label, and keep the notes reason codes', () => {
    for (const note of ORDER_CANCEL_NOTES) {
      expect(isReasonCode(note), note).toBe(true)
      expect(ORDER_CANCEL_NOTE_LABELS[note]).toMatch(/^[A-Z][^.]*$/)
    }
  })
})

describe('what a reader of orders sees', () => {
  // The detail of an order and of a conversion always carries its
  // journals and its outbox events. That holds while every role that
  // reads orders also reads the ledger and the outbox. The audit trail
  // is different: a reviewer reads orders and not the audit log, so it
  // is left out for them.
  it('is a role that reads the ledger and the outbox too', () => {
    for (const role of ROLES) {
      const permissions = permissionsFor([role])
      if (!permissions.includes('ops:orders:read')) continue
      expect(permissions, role).toContain('ops:ledger:read')
      expect(permissions, role).toContain('ops:outbox:read')
    }
  })
})
