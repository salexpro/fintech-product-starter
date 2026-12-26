import 'server-only'

import type { Party } from '~domain/business/details'
import type { CheckOutcome } from '~domain/business/sandbox'

/**
 * What the app needs from a provider of business checks, in the app's
 * own words. One case covers the company and everyone listed with it.
 *
 * The provider only reports. It never decides: a member of staff does,
 * with what it found on the screen.
 */
export interface KybPort {
  /**
   * Opens a case for one sending of an application.
   *
   * `key` names the application and the sending
   * (`kyb-case:<applicationId>:<submission>`, from providerKey). A
   * second call with the same key opens nothing new and returns the
   * first case.
   */
  openCase(input: KybCaseInput): Promise<{ reference: string }>
  /**
   * Where a case stands at `now`. Safe to call any number of times. An
   * unknown reference is a ProviderError that is not retryable.
   */
  getCase(reference: string, now: Date): Promise<KybCaseResult>
}

export interface KybCaseInput {
  /** The provider's idempotency key for this call. */
  key: string
  applicationId: string
  company: {
    legalName: string
    registrationNumber: string
    country: string
    registeredAddress: string
  }
  parties: readonly (Pick<
    Party,
    'name' | 'country' | 'shareBps' | 'control' | 'isApplicant'
  > & {
    /** The app's id for the person, which the answer comes back under. */
    partyId: string
  })[]
  /** The app's clock, which a test controls. */
  now: Date
}

export interface KybFinding {
  outcome: CheckOutcome
  /**
   * Why, in the provider's own code. The flow stores one it knows as it
   * is, and any other as PROVIDER_REJECTED. Null when clear.
   */
  reason: string | null
}

export type KybCaseResult =
  | { status: 'pending' }
  | {
      status: 'done'
      company: KybFinding
      /** One entry a person. Someone who is missing counts as failed. */
      parties: readonly { partyId: string; finding: KybFinding }[]
    }
