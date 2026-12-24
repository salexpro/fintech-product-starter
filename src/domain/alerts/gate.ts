import type { Permission } from '../authz/permissions'
import { firstRefusal, needsPermission, type Gate } from '../ops/gate'

/**
 * Whether a person may take an alert, and if not, why. Taking it says
 * "I'm on it": the others see who has it, and an urgent one is said again
 * less often. It hides nothing and ends nothing, so it asks for no fresh
 * code.
 */
export const ALERT_TAKE_PERMISSION = 'ops:alerts:take' satisfies Permission

export const ALERT_ACTIONS = ['take'] as const
export type AlertAction = (typeof ALERT_ACTIONS)[number]

/** The codes the API refuses with. */
export const ALERT_ERROR_CODES = {
  over: 'ALERT_OVER',
  already_yours: 'ALERT_ALREADY_YOURS',
} as const

/** In the order they are checked. */
export const ALERT_GATE_REASONS = [
  ALERT_ERROR_CODES.over,
  'ALERT_TAKE_NOT_PERMITTED',
  ALERT_ERROR_CODES.already_yours,
] as const
export type AlertGateReason = (typeof ALERT_GATE_REASONS)[number]

export const ALERT_GATE_MESSAGES: Record<AlertGateReason, string> = {
  ALERT_OVER: 'This is over already.',
  ALERT_TAKE_NOT_PERMITTED: 'Your role can look at alerts but not take them.',
  ALERT_ALREADY_YOURS: 'You have taken this.',
}

export function alertGate(input: {
  alert: { closedAt: Date | null; takenBy: string | null }
  permissions: readonly Permission[]
  actorId: string
}): Gate<AlertAction, AlertGateReason> {
  const { alert, actorId, permissions } = input
  const rule = (passes: boolean, reason: AlertGateReason) => ({
    passes,
    reason,
    message: ALERT_GATE_MESSAGES[reason],
  })
  return {
    take: firstRefusal<AlertGateReason>([
      rule(alert.closedAt === null, 'ALERT_OVER'),
      needsPermission<AlertGateReason>(
        { permissions, permission: ALERT_TAKE_PERMISSION },
        'ALERT_TAKE_NOT_PERMITTED',
        ALERT_GATE_MESSAGES.ALERT_TAKE_NOT_PERMITTED
      ),
      rule(alert.takenBy !== actorId, 'ALERT_ALREADY_YOURS'),
    ]),
  }
}
