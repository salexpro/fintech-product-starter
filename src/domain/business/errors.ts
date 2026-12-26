/**
 * The codes the API answers with when business onboarding refuses a
 * request for a reason of its own. Each is a business answer: reloading
 * does not change it. A stale row is a different thing, STALE_RECORD.
 */
export const BUSINESS_ERROR_CODES = {
  /** The business is verified already. There is nothing to apply for. */
  already_verified: 'BUSINESS_ALREADY_VERIFIED',
  /**
   * The application is being checked or reviewed. It cannot change or
   * be sent again until it comes back.
   */
  locked: 'BUSINESS_APPLICATION_LOCKED',
  /** The last application was declined for good. No new one is taken. */
  closed: 'BUSINESS_APPLICATION_CLOSED',
  /** Staff tried to decide an application that is not waiting for a reviewer. */
  not_in_review: 'KYB_APPLICATION_NOT_IN_REVIEW',
  /**
   * Staff tried to decide their own application. It goes in the audit
   * log only: the answer is 404, as for an id that does not exist.
   */
  own_application: 'KYB_OWN_APPLICATION',
  /** Staff tried to approve while a check of the company or a person failed. */
  check_failed: 'KYB_CHECK_FAILED',
  /** Something was referred or flagged, and the approval does not say why it is fine. */
  reason_required: 'KYB_APPROVAL_REASON_REQUIRED',
} as const

export type BusinessErrorCode =
  (typeof BUSINESS_ERROR_CODES)[keyof typeof BUSINESS_ERROR_CODES]
