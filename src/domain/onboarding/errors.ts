/**
 * The codes the API answers with when onboarding refuses a request for
 * a reason of its own. Each is a business answer: reloading does not
 * change it. A stale row is a different thing, STALE_RECORD.
 */
export const ONBOARDING_ERROR_CODES = {
  /** The customer is verified already. There is nothing to apply for. */
  already_verified: 'ONBOARDING_ALREADY_VERIFIED',
  /**
   * The application is with the provider or a reviewer. The person
   * cannot change it or send it again until it comes back.
   */
  locked: 'ONBOARDING_LOCKED',
  /** The last application was declined for good. No new one is taken. */
  closed: 'ONBOARDING_CLOSED',
  /** There is no saved application to send. */
  nothing_to_submit: 'ONBOARDING_NOTHING_TO_SUBMIT',
  /** The check asked for an answer, and it is still missing. */
  info_missing: 'ONBOARDING_INFO_MISSING',
  /** Staff tried to decide an application that is not waiting for a reviewer. */
  not_in_review: 'KYC_APPLICATION_NOT_IN_REVIEW',
  /** Staff tried to decide their own application. */
  own_application: 'KYC_OWN_APPLICATION',
  /** The sandbox check was already finished, or has run out of time. */
  check_not_open: 'KYC_CHECK_NOT_OPEN',
} as const

export type OnboardingErrorCode =
  (typeof ONBOARDING_ERROR_CODES)[keyof typeof ONBOARDING_ERROR_CODES]
