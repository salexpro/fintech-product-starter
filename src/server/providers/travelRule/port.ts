import 'server-only'

import type { Counterparty } from '~domain/travel-rule/details'
import type { Ivms101 } from '~domain/travel-rule/ivms101'
import type { AddressAssessment } from '~domain/travel-rule/record'

/**
 * The Travel Rule port: what the app needs from a vendor that knows
 * which provider holds an address, and that carries the details of a
 * send to that provider before the money goes. It is written in the
 * app's words (docs/providers/travel-rule.md).
 */

/** What is told to the provider that receives a send. */
export interface TravelRuleMessage {
  /** Who sends and who receives, in the shape of IVMS101. */
  ivms101: Ivms101
  /** The send itself. */
  transfer: {
    asset: 'ACUSD'
    /** Minor units of ACUSD, six decimals. */
    amount: bigint
    address: string
    /** When the customer asked for it. */
    requestedAt: Date
  }
}

export interface AssessAddressInput {
  address: string
  /** The app's own id of the customer, never their name. */
  customerId: string
  /**
   * Names the send the question is about, for the vendor's log. It is a
   * question and changes nothing, so asked again it may be answered
   * otherwise.
   */
  key: string
}

export interface SendExchangeInput {
  /**
   * The idempotency key. It names the send, `travel-rule:<transferId>`
   * (providerKey), so a message that is sent again under any event
   * reaches the provider once.
   */
  key: string
  counterpartyId: string
  message: TravelRuleMessage
  /** The reading of the app's clock at the call. */
  now: Date
}

/** Where an exchange stands. */
export type ExchangeResult =
  /** The provider has not answered yet. */
  | { status: 'pending' }
  /** The provider confirms the recipient and takes the transfer. */
  | { status: 'accepted' }
  /**
   * The provider says no. `not_matched` is the one reason the app acts
   * on: no such customer at the address. Any other is only a no, and is
   * not kept, since the words could name someone.
   */
  | { status: 'declined'; reason: string }

export interface TravelRulePort {
  /** The providers the vendor can reach, for the form and the check. */
  counterparties(): Promise<Counterparty[]>
  /** Which provider holds an address, and whether the customer controls it. */
  assessAddress(input: AssessAddressInput): Promise<AddressAssessment>
  /**
   * Sends the message. Answers with the vendor's id for the exchange as
   * soon as it is taken.
   *
   * @throws ProviderError, retryable for an outage and not for a
   * refusal that will not change. Its message must not repeat a name.
   */
  send(input: SendExchangeInput): Promise<{ reference: string }>
  /**
   * Where an exchange stands at `now`, by the reference `send` returned.
   *
   * @throws ProviderError
   */
  getExchange(reference: string, now: Date): Promise<ExchangeResult>
}
