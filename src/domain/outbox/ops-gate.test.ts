import { describe, expect, it } from 'vitest'

import { permissionsFor, type Permission } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
  OUTBOX_STATUSES,
  type OutboxStatus,
} from './events'
import {
  knownSwitchKeys,
  OUTBOX_EVENT_ACTIONS,
  OUTBOX_EVENT_GATE_REASONS,
  OUTBOX_OPS_ERROR_CODES,
  OUTBOX_REQUEUE_NOTE_LABELS,
  OUTBOX_REQUEUE_NOTES,
  OUTBOX_SWITCH_ACTIONS,
  OUTBOX_SWITCH_GATE_REASONS,
  OUTBOX_SWITCH_NOTE_LABELS,
  OUTBOX_SWITCH_NOTES,
  OUTBOX_SWITCH_NOTES_FOR,
  switchNoteFits,
  outboxEventGate,
  outboxGateMessage,
  outboxSwitchGate,
  type OutboxEventGateReason,
  type OutboxSwitchGateReason,
} from './ops-gate'

// An event of the person's own records is 404 before the gate, and a
// switch belongs to no customer, so the matrix has no "own customer"
// side: a state (or a known key) and a role, every pair. The journey
// rule of demo mode is tested with the other gates' in
// src/domain/demo/journeys-gates.test.ts.

const KNOWN = knownSwitchKeys(['transfer.created', 'order.created'])

describe('knownSwitchKeys', () => {
  it('is the emergency stop and one pause per handler type', () => {
    expect(KNOWN).toEqual([
      OUTBOX_PAUSED_SWITCH,
      handlerPausedSwitch('transfer.created'),
      handlerPausedSwitch('order.created'),
    ])
    expect(knownSwitchKeys([])).toEqual([OUTBOX_PAUSED_SWITCH])
  })
})

describe('outboxEventGate: the whole matrix', () => {
  const cases = OUTBOX_STATUSES.flatMap((status) =>
    [true, false].flatMap((handled) =>
      [...ROLES, null].map((role) => ({ status, handled, role }) as const)
    )
  )

  /** The answer the rules give, written out apart from the function. */
  function expected(
    status: OutboxStatus,
    handled: boolean,
    permissions: readonly Permission[]
  ): OutboxEventGateReason | null {
    if (status !== 'dead') return 'OUTBOX_EVENT_NOT_DEAD'
    if (!handled) return 'OUTBOX_EVENT_NOT_HANDLED'
    if (!permissions.includes('ops:outbox:manage')) {
      return 'OUTBOX_MANAGE_NOT_PERMITTED'
    }
    return null
  }

  it('covers every status, with and without a handler, and every role', () => {
    expect(cases).toHaveLength(OUTBOX_STATUSES.length * 2 * (ROLES.length + 1))
  })

  it.each(cases)(
    'an event that is $status, handled: $handled, a caller with role $role',
    ({ status, handled, role }) => {
      const permissions = role ? permissionsFor([role]) : []
      const gate = outboxEventGate({ event: { status, handled }, permissions })

      expect(Object.keys(gate)).toEqual([...OUTBOX_EVENT_ACTIONS])
      const reason = expected(status, handled, permissions)
      expect(gate.requeue).toEqual(
        reason === null
          ? { allowed: true }
          : {
              allowed: false,
              reason,
              message: outboxGateMessage(reason, status),
            }
      )
    }
  )

  it('opens a dead event to an admin, and to nobody else', () => {
    const allowed = ROLES.filter(
      (role) =>
        outboxEventGate({
          event: { status: 'dead', handled: true },
          permissions: permissionsFor([role]),
        }).requeue.allowed
    )
    expect(allowed).toEqual(['ops_admin'])
  })

  it('names an event that is not dead first, whoever asks', () => {
    for (const status of ['pending', 'processing', 'done'] as const) {
      expect(
        outboxEventGate({ event: { status, handled: false }, permissions: [] })
          .requeue
      ).toMatchObject({ reason: 'OUTBOX_EVENT_NOT_DEAD' })
    }
  })

  it('names a type with no handler before a missing permission', () => {
    expect(
      outboxEventGate({
        event: { status: 'dead', handled: false },
        permissions: permissionsFor(['ops_admin']),
      }).requeue
    ).toEqual({
      allowed: false,
      reason: 'OUTBOX_EVENT_NOT_HANDLED',
      message:
        'This version has no handler for its type, so it would wait for ever. Release one first.',
    })
  })
})

describe('outboxSwitchGate: the whole matrix', () => {
  const keys = [
    OUTBOX_PAUSED_SWITCH,
    handlerPausedSwitch('order.created'),
    handlerPausedSwitch('nobody.handles'),
    'maintenance_mode',
  ]
  const cases = keys.flatMap((key) =>
    [...ROLES, null].map((role) => ({ key, role }) as const)
  )

  function expected(
    key: string,
    permissions: readonly Permission[]
  ): OutboxSwitchGateReason | null {
    if (!KNOWN.includes(key)) return 'OUTBOX_SWITCH_UNKNOWN'
    if (!permissions.includes('ops:outbox:manage')) {
      return 'OUTBOX_MANAGE_NOT_PERMITTED'
    }
    return null
  }

  it.each(cases)(
    'the switch $key, a caller with role $role',
    ({ key, role }) => {
      const permissions = role ? permissionsFor([role]) : []
      const gate = outboxSwitchGate({ key, knownKeys: KNOWN, permissions })

      expect(Object.keys(gate)).toEqual([...OUTBOX_SWITCH_ACTIONS])
      const reason = expected(key, permissions)
      expect(gate.set).toEqual(
        reason === null
          ? { allowed: true }
          : { allowed: false, reason, message: outboxGateMessage(reason) }
      )
    }
  )

  it('names an unknown switch before a missing permission', () => {
    expect(
      outboxSwitchGate({
        key: 'maintenance_mode',
        knownKeys: KNOWN,
        permissions: [],
      }).set
    ).toMatchObject({ reason: 'OUTBOX_SWITCH_UNKNOWN' })
  })

  it('takes no switch for a handler the code does not have', () => {
    const gate = outboxSwitchGate({
      key: handlerPausedSwitch('nobody.handles'),
      knownKeys: KNOWN,
      permissions: permissionsFor(['ops_admin']),
    })
    expect(gate.set).toMatchObject({ reason: 'OUTBOX_SWITCH_UNKNOWN' })
  })
})

describe('the reasons', () => {
  it('are reason codes, and use the codes the API answers with', () => {
    expect(OUTBOX_EVENT_GATE_REASONS).toEqual([
      'OUTBOX_EVENT_NOT_DEAD',
      'OUTBOX_EVENT_NOT_HANDLED',
      'OUTBOX_MANAGE_NOT_PERMITTED',
      'DEMO_OTHER_TOUR',
    ])
    expect(OUTBOX_SWITCH_GATE_REASONS).toEqual([
      'OUTBOX_SWITCH_UNKNOWN',
      'OUTBOX_MANAGE_NOT_PERMITTED',
    ])
    for (const reason of [
      ...OUTBOX_EVENT_GATE_REASONS,
      ...OUTBOX_SWITCH_GATE_REASONS,
    ]) {
      expect(isReasonCode(reason), reason).toBe(true)
    }
    expect(OUTBOX_EVENT_GATE_REASONS).toContain(
      OUTBOX_OPS_ERROR_CODES.event_not_dead
    )
    expect(OUTBOX_EVENT_GATE_REASONS).toContain(
      OUTBOX_OPS_ERROR_CODES.event_not_handled
    )
    expect(OUTBOX_SWITCH_GATE_REASONS).toContain(
      OUTBOX_OPS_ERROR_CODES.switch_unknown
    )
  })

  it('each have one short sentence, in plain words', () => {
    const reasons = [
      ...OUTBOX_EVENT_GATE_REASONS,
      ...OUTBOX_SWITCH_GATE_REASONS,
    ]
    for (const reason of reasons) {
      for (const status of [undefined, ...OUTBOX_STATUSES]) {
        const message = outboxGateMessage(reason, status)
        expect(message).toMatch(/^[A-Z].*\.$/)
        expect(message.length).toBeLessThan(100)
        expect(message).not.toMatch(/[–—]/)
        expect(message).not.toContain(reason)
      }
    }
  })

  it('say what an event that is not dead is doing', () => {
    expect(outboxGateMessage('OUTBOX_EVENT_NOT_DEAD', 'pending')).toContain(
      'waiting for its next attempt'
    )
    expect(outboxGateMessage('OUTBOX_EVENT_NOT_DEAD', 'done')).toContain(
      'This one is done'
    )
  })
})

describe('the notes', () => {
  it('are reason codes, each with a label', () => {
    for (const note of OUTBOX_REQUEUE_NOTES) {
      expect(isReasonCode(note), note).toBe(true)
      expect(OUTBOX_REQUEUE_NOTE_LABELS[note]).toMatch(/^[A-Z][^.]*$/)
    }
    for (const note of OUTBOX_SWITCH_NOTES) {
      expect(isReasonCode(note), note).toBe(true)
      expect(OUTBOX_SWITCH_NOTE_LABELS[note]).toMatch(/^[A-Z][^.]*$/)
    }
  })

  it('offer each switch note for turning on or for turning off, never both', () => {
    const { on, off } = OUTBOX_SWITCH_NOTES_FOR
    expect([...on, ...off].sort()).toEqual([...OUTBOX_SWITCH_NOTES].sort())
    expect(
      on.filter((note) => (off as readonly string[]).includes(note))
    ).toEqual([])
  })

  it('fit turning a switch on or off, and not the other way', () => {
    for (const note of OUTBOX_SWITCH_NOTES_FOR.on) {
      expect(switchNoteFits(note, true), note).toBe(true)
      expect(switchNoteFits(note, false), note).toBe(false)
    }
    for (const note of OUTBOX_SWITCH_NOTES_FOR.off) {
      expect(switchNoteFits(note, false), note).toBe(true)
      expect(switchNoteFits(note, true), note).toBe(false)
    }
  })
})
