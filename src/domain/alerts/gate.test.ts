import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import { ALERT_GATE_MESSAGES, alertGate, type AlertGateReason } from './gate'

const OPEN = { closedAt: null, takenBy: null }

const gate = (
  alert: Partial<{ closedAt: Date | null; takenBy: string | null }> = {},
  role: 'ops_reviewer' | 'ops_admin' | 'auditor' = 'ops_reviewer'
) =>
  alertGate({
    alert: { ...OPEN, ...alert },
    permissions: permissionsFor([role]),
    actorId: 'riley',
  }).take

const refused = (reason: AlertGateReason) => ({
  allowed: false,
  reason,
  message: ALERT_GATE_MESSAGES[reason],
})

describe('taking an alert', () => {
  it('is for a reviewer and an admin', () => {
    expect(gate()).toEqual({ allowed: true })
    expect(gate({}, 'ops_admin')).toEqual({ allowed: true })
    expect(gate({}, 'auditor')).toEqual(refused('ALERT_TAKE_NOT_PERMITTED'))
  })

  it('can be done over from somebody else, and not twice by one', () => {
    expect(gate({ takenBy: 'morgan' })).toEqual({ allowed: true })
    expect(gate({ takenBy: 'riley' })).toEqual(refused('ALERT_ALREADY_YOURS'))
  })

  it('is no use once it is over', () => {
    expect(gate({ closedAt: new Date() })).toEqual(refused('ALERT_OVER'))
  })
})
