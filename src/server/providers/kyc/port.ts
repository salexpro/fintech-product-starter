import 'server-only'

import type { InfoRequest, OnboardingAnswers } from '~domain/onboarding/answers'
import type { ReferralReason } from '~domain/onboarding/application'

/**
 * What the app needs from a provider of identity checks, in the app's
 * own words. Nothing here knows a vendor.
 *
 * A check has two halves. The app opens a session and hands over what
 * the person answered. The person then finishes the check on the
 * provider's side: a hosted page where a real provider asks for a
 * document and a selfie. The app never sees those. It asks for the
 * result until there is one.
 */
export interface KycPort {
  /**
   * Opens a check for one submission of an application.
   *
   * `key` names the application and its submission
   * (`kyc-session:<applicationId>:<submission>`, from providerKey). A
   * second call with the same key must open nothing new and return the
   * first session, because the step runs again after a crash, a retry
   * or a requeue, each time under whatever event carries it.
   */
  createSession(input: KycSessionInput): Promise<KycSession>
  /**
   * Where a check stands at `now`. Safe to call any number of times.
   * An unknown reference is a ProviderError that is not retryable.
   */
  getResult(reference: string, now: Date): Promise<KycResult>
}

export interface KycSessionInput {
  /** The provider's idempotency key for this call. */
  key: string
  applicationId: string
  customerId: string
  answers: OnboardingAnswers
  /** The app's clock, which a test controls. */
  now: Date
}

export interface KycSession {
  /** The provider's own id for the check. The app stores it and asks by it. */
  reference: string
  /**
   * Where the person finishes the check: a path in this app for the
   * mock, an address on the provider's side for a real one.
   */
  checkUrl: string
  /** When the provider closes a check nobody finished. */
  expiresAt: Date
}

export type KycResult =
  /**
   * Not decided yet. `waitingFor` says whose turn it is: the person
   * still has to finish the check, or the provider is deciding.
   */
  | { status: 'pending'; waitingFor: 'customer' | 'provider' }
  | { status: 'approved' }
  /** The provider wants one more answer before it decides. */
  | { status: 'needs_info'; request: InfoRequest }
  /**
   * The provider cannot decide. A member of staff has to, and reads the
   * reason. Leave out one that is not on the list: the vendor's own words
   * are not kept.
   */
  | { status: 'in_review'; reason?: ReferralReason }
  | {
      status: 'rejected'
      /**
       * Why, in the provider's own code or words. The flow maps it to
       * a code the product knows before it stores it
       * (reasonFromProvider), and never shows it as it is.
       */
      reason: string
      /** Whether the person may apply again. */
      retryAllowed: boolean
    }
  /** Nobody finished the check before the provider closed it. */
  | { status: 'expired' }

export type KycResultStatus = KycResult['status']
