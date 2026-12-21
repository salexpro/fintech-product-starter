import 'server-only'

import { PROVIDER_DEADLINE_MS } from '~domain/providers/kinds'
import type { Counterparty } from '~domain/travel-rule/details'
import { withDeadline } from '~server/providers/deadline'
import { classifyProviderError, ProviderError } from '~server/providers/errors'
import {
  travelRuleProvider,
  type TravelRulePort,
} from '~server/providers/travelRule'

/** A call to the Travel Rule vendor failed. */
export class VendorCallError extends ProviderError {}

/**
 * Calls the Travel Rule vendor. What it says when a call fails is not
 * kept: a vendor can repeat a name it was sent, and an error ends up in
 * the outbox, in the log and in tables that cannot be edited. The code
 * stays, and says whether another try may help.
 *
 * `until` is when the caller stops waiting, on the machine's clock, so
 * that several calls in a row can share one deadline.
 */
export async function askVendor<T>(
  until: number,
  call: (vendor: TravelRulePort) => Promise<T>
): Promise<T> {
  try {
    return await withDeadline(
      'travelRule',
      Math.max(1, until - Date.now()),
      () => call(travelRuleProvider.get())
    )
  } catch (error) {
    const { code, retryable } = classifyProviderError(error)
    throw new VendorCallError({
      code,
      retryable,
      provider: 'travelRule',
      message: 'A call to the Travel Rule vendor failed',
    })
  }
}

/**
 * The providers a customer can name, or null when the vendor does not
 * answer. A list of addresses, and taking one off it, must not depend
 * on a vendor.
 */
export async function counterpartiesOrNull(): Promise<Counterparty[] | null> {
  try {
    return await askVendor(
      Date.now() + PROVIDER_DEADLINE_MS.travelRule,
      (vendor) => vendor.counterparties()
    )
  } catch {
    return null
  }
}
