import { checkPersonName } from './names'

/**
 * What a customer says about an address when they add it: who holds the
 * wallet, and who receives the money there. Every send to the address
 * copies the answers, so they are asked once.
 */

/** Who holds the keys of the wallet behind an address. */
export const WALLET_HOLDERS = [
  /** A provider, such as an exchange, for its customer. */
  'provider',
  /** The person themselves: a self-hosted wallet. */
  'self_hosted',
] as const
export type WalletHolder = (typeof WALLET_HOLDERS)[number]

/** Who receives what is sent there. */
export const RECIPIENTS = [
  /** The customer. */
  'self',
  /** Another person, by name. */
  'other',
] as const
export type Recipient = (typeof RECIPIENTS)[number]

/** The longest id and name of a provider the app keeps. */
export const PROVIDER_ID_MAX = 64

/** A provider the Travel Rule vendor can reach, as a form lists it. */
export interface Counterparty {
  id: string
  name: string
}

/** The answers, as a form or a request gives them. */
export interface AddressDetails {
  heldBy: WalletHolder
  /**
   * The provider that holds it, by its id on the list. Null for one
   * that is not on the list, and for a self-hosted wallet.
   */
  providerId: string | null
  recipient: Recipient
  /** The full name of the other person. Null when it is the customer. */
  recipientName: string | null
}

export type DetailsCheck =
  | { ok: true; details: AddressDetails }
  | { ok: false; field: keyof AddressDetails; message: string }

/**
 * Whether the answers fit together, and the form they are kept in.
 * `listed` holds the ids of the providers that can be chosen.
 */
export function checkAddressDetails(
  input: AddressDetails,
  listed: readonly string[]
): DetailsCheck {
  if (input.heldBy === 'self_hosted' && input.providerId !== null) {
    return {
      ok: false,
      field: 'providerId',
      message: 'A wallet of your own has no provider.',
    }
  }
  if (input.providerId !== null && !listed.includes(input.providerId)) {
    return {
      ok: false,
      field: 'providerId',
      message: 'Choose a provider from the list, or say it is another one.',
    }
  }
  if (input.recipient === 'self') {
    if (input.recipientName === null) return { ok: true, details: { ...input } }
    return {
      ok: false,
      field: 'recipientName',
      message: 'Leave the name out when you receive it yourself.',
    }
  }
  const name = checkPersonName(input.recipientName ?? '')
  return name.ok
    ? { ok: true, details: { ...input, recipientName: name.name } }
    : { ok: false, field: 'recipientName', message: name.message }
}

/** Whose wallet an address is, in a few words for its customer. */
export function describeHolder(details: {
  heldBy: WalletHolder
  providerName: string | null
  recipient: Recipient
  recipientName: string | null
}): string {
  const mine = details.recipient === 'self'
  const who = details.recipientName ?? 'another person'
  if (details.heldBy === 'self_hosted') {
    return mine ? 'Your own wallet' : `A wallet of ${who}`
  }
  const provider = details.providerName ?? 'another provider'
  return mine
    ? `Your account at ${provider}`
    : `The account of ${who} at ${provider}`
}
