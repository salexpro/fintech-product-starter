import 'server-only'

/**
 * The outbox events of an identity application. Both are about the
 * aggregate `kyc_application`, so the drain handles them one at a time
 * and in order for each application.
 */
export const APPLICATION_EVENTS = {
  /**
   * The person sent their answers. The handler opens the provider's
   * check. Keyed by the number of the submission, so sending again
   * after a request for more is a new event.
   */
  submitted: 'kyc_application.submitted',
  /**
   * The sweeper says it is time to ask the provider where the check
   * stands. Keyed by submission, state and attempt, so every poll is
   * an event of its own.
   */
  checkDue: 'kyc_application.check_due',
} as const

/** The number of the submission an event is about, or null if absent. */
export function submissionOf(payload: Record<string, unknown>): number | null {
  const { submission } = payload
  return typeof submission === 'number' && Number.isInteger(submission)
    ? submission
    : null
}
