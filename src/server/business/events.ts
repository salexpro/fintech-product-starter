import 'server-only'

/**
 * The outbox events of a business application, handled one at a time
 * and in order for each. Their payload is the number of the sending:
 * never a name.
 */
export const BUSINESS_APPLICATION_EVENTS = {
  /** It was sent. The handler opens the case with the provider. */
  submitted: 'kyb_application.submitted',
  /** The sweeper says it is time to ask the provider again. */
  checkDue: 'kyb_application.check_due',
} as const
