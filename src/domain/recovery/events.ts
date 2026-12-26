import type { OutboxEventInput } from '../outbox/events'

/**
 * The outbox events of the ways back in. Each one ends in a mail, so all of
 * them go in the lane of the deliveries: a mail service that is down holds no
 * money back (src/server/recovery/handlers.ts).
 */
export const RECOVERY_EVENTS = {
  /**
   * Somebody asked for a new password for an address. Next: look for the
   * person, and send them a link if there is one.
   */
  password_asked: 'recovery.password_asked',
  /** Somebody got back into an account. Next: tell its owner. */
  recorded: 'recovery.recorded',
  /**
   * Somebody made new backup codes. Next: tell the owner. It is no recovery,
   * and holds nothing back.
   */
  codes_made: 'recovery.codes_made',
} as const

export const PASSWORD_REQUEST_AGGREGATE = 'password_request'
export const RECOVERY_AGGREGATE = 'account_recovery'
export const BACKUP_CODES_AGGREGATE = 'backup_codes'

/** The address is not in it: events are kept, and staff can read them. */
export const passwordAskedEvent = (requestId: string): OutboxEventInput => ({
  aggregateType: PASSWORD_REQUEST_AGGREGATE,
  aggregateId: requestId,
  type: RECOVERY_EVENTS.password_asked,
  key: 'asked',
})

export const recoveryRecordedEvent = (
  recoveryId: string
): OutboxEventInput => ({
  aggregateType: RECOVERY_AGGREGATE,
  aggregateId: recoveryId,
  type: RECOVERY_EVENTS.recorded,
  key: 'recorded',
})

/** What the event of new backup codes says: whose, and when. */
export type CodesMade = { userId: string; at: string }

/**
 * Each set of codes has an id of its own. A mail that nobody could send holds
 * back what comes after it for the same record, and must not do so for the
 * next set.
 */
export const codesMadeEvent = (
  setId: string,
  made: { userId: string; at: Date }
): OutboxEventInput => ({
  aggregateType: BACKUP_CODES_AGGREGATE,
  aggregateId: setId,
  type: RECOVERY_EVENTS.codes_made,
  key: 'made',
  payload: {
    userId: made.userId,
    at: made.at.toISOString(),
  } satisfies CodesMade,
})
