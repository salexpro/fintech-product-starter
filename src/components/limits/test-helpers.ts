import type { Limits } from './limits-query'

type Room = Limits['deposit']['room']['USD']

const none = (limit: string) => ({ limit, used: '0.00' })

/**
 * The limits of a standard customer who has moved nothing yet, as the API
 * sends them. More than any of it may move in one transfer.
 */
export function limitsBody(patch: Partial<Limits> = {}): Limits {
  const room = (now: string): Room => ({
    now,
    stop: 'LIMIT_24_HOURS',
    next: null,
  })
  return {
    level: 'standard',
    nextLevel: null,
    withdrawal: {
      day: none('10000.00'),
      month: none('50000.00'),
      room: { USD: room('10000.00'), ACUSD: room('10000.000000') },
    },
    deposit: {
      day: none('25000.00'),
      month: none('100000.00'),
      room: { USD: room('25000.00') },
    },
    held: { amount: '0.00', clearAt: null, days: 5 },
    unsettled: { amount: '0.00', settlesAt: null },
    recoveryHoldUntil: null,
    ...patch,
  }
}

/** The same with this room for a withdrawal of dollars. */
export function withdrawalRoom(room: Partial<Room>): Limits {
  const limits = limitsBody()
  limits.withdrawal.room.USD = { ...limits.withdrawal.room.USD, ...room }
  return limits
}
