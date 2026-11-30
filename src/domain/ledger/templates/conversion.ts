import { ASSETS } from '../../money/assets'
import { rescale } from '../../money/decimal'
import { customerAccountCode, PLATFORM_ACCOUNTS } from '../accounts'
import { credit, debit, type Journal } from '../journal'
import { defineTemplate } from './template'

/**
 * Conversion between dollars and ACUSD, one to one.
 *
 * Buying ACUSD mints it, and selling ACUSD burns it. Both run in four
 * journals so a failure at any point has a journal to undo:
 *
 *   lock -> reserve -> submit -> confirm
 *
 * A mint posts its middle two together, as one step: see mintAccepted.
 *
 * Conversions are priced in whole cents. The ACUSD amount is the dollar
 * amount at six decimals, so no step rounds, and when nothing is in
 * flight the dollars in plat:reserve equal the ACUSD in plat:circulation.
 */
export interface ConversionInput {
  conversionId: string
  customerId: string
  /** Cents. The ACUSD amount follows from it. */
  usdAmount: bigint
}

const reserve = PLATFORM_ACCOUNTS.reserve.code
const supply = PLATFORM_ACCOUNTS.circulation.code

/** The ACUSD minor units worth `usdAmount` cents. Exact. */
export function acusdFor(usdAmount: bigint): bigint {
  return rescale(usdAmount, ASSETS.USD.scale, ASSETS.ACUSD.scale, 'down')
}

// Dollars to ACUSD (mint)

/** The customer asked to buy ACUSD: their dollars are locked. */
export const mintLocked = defineTemplate(
  'conversion.mint.locked',
  ({ conversionId, customerId, usdAmount }: ConversionInput) => {
    const customer = customerAccountCode(customerId)
    return {
      reference: conversionId,
      entries: [
        debit(customer, 'USD', 'available', usdAmount),
        credit(customer, 'USD', 'locked', usdAmount),
      ],
    }
  }
)

/**
 * The locked dollars move into the reserve that will back the new ACUSD.
 *
 * Never posted apart from mintSubmitted: post both through mintAccepted,
 * in one transaction. On its own it takes the dollars out of the
 * customer's locked balance while no ACUSD is due to them yet, and for
 * that moment their balances show the money nowhere.
 */
export const mintReserved = defineTemplate(
  'conversion.mint.reserved',
  ({ conversionId, customerId, usdAmount }: ConversionInput) => ({
    reference: conversionId,
    entries: [
      debit(customerAccountCode(customerId), 'USD', 'locked', usdAmount),
      credit(reserve, 'USD', 'reserved', usdAmount),
    ],
  })
)

/**
 * The mint was sent to the chain: the ACUSD is pending and due to the
 * customer.
 *
 * Never posted apart from mintReserved: post both through mintAccepted,
 * in one transaction. On its own, before the reserve, it would put
 * ACUSD in the supply with no dollars behind it.
 */
export const mintSubmitted = defineTemplate(
  'conversion.mint.submitted',
  ({ conversionId, customerId, usdAmount }: ConversionInput) => {
    const acusd = acusdFor(usdAmount)
    return {
      reference: conversionId,
      entries: [
        debit(supply, 'ACUSD', 'pending', acusd),
        credit(customerAccountCode(customerId), 'ACUSD', 'due', acusd),
      ],
    }
  }
)

/**
 * The issuer accepted the mint: the customer's locked dollars go into
 * the reserve, and the ACUSD becomes due to them. Two journals,
 * mintReserved then mintSubmitted, that are one step and are posted in
 * one transaction:
 *
 *   for (const journal of mintAccepted(input)) await post(tx, journal)
 *
 * Together they keep both sides whole. The dollars stay locked until
 * the ACUSD is due, so the customer never sees the money disappear,
 * and the reserve never backs less than the supply. `revert` gives the
 * two journals that undo it, last first, posted together in the same
 * way when a mint fails on chain.
 */
export const mintAccepted = Object.assign(
  (input: ConversionInput): readonly [Journal, Journal] => [
    mintReserved(input),
    mintSubmitted(input),
  ],
  {
    revert: (input: ConversionInput): readonly [Journal, Journal] => [
      mintSubmitted.revert(input),
      mintReserved.revert(input),
    ],
  }
)

/** The chain confirmed: the ACUSD is in circulation and the customer can use it. */
export const mintConfirmed = defineTemplate(
  'conversion.mint.confirmed',
  ({ conversionId, customerId, usdAmount }: ConversionInput) => {
    const acusd = acusdFor(usdAmount)
    const customer = customerAccountCode(customerId)
    return {
      reference: conversionId,
      entries: [
        debit(supply, 'ACUSD', 'circulation', acusd),
        credit(supply, 'ACUSD', 'pending', acusd),
        debit(customer, 'ACUSD', 'due', acusd),
        credit(customer, 'ACUSD', 'available', acusd),
      ],
    }
  }
)

// ACUSD to dollars (burn)

/** The customer asked to sell ACUSD: the tokens are locked. */
export const burnLocked = defineTemplate(
  'conversion.burn.locked',
  ({ conversionId, customerId, usdAmount }: ConversionInput) => {
    const acusd = acusdFor(usdAmount)
    const customer = customerAccountCode(customerId)
    return {
      reference: conversionId,
      entries: [
        debit(customer, 'ACUSD', 'available', acusd),
        credit(customer, 'ACUSD', 'locked', acusd),
      ],
    }
  }
)

/** The dollars that back those tokens are set aside to pay the customer. */
export const burnReserved = defineTemplate(
  'conversion.burn.reserved',
  ({ conversionId, usdAmount }: ConversionInput) => ({
    reference: conversionId,
    entries: [
      debit(reserve, 'USD', 'reserved', usdAmount),
      credit(reserve, 'USD', 'due', usdAmount),
    ],
  })
)

/** The burn was sent to the chain: that part of the supply is pending. */
export const burnSubmitted = defineTemplate(
  'conversion.burn.submitted',
  ({ conversionId, usdAmount }: ConversionInput) => {
    const acusd = acusdFor(usdAmount)
    return {
      reference: conversionId,
      entries: [
        debit(supply, 'ACUSD', 'pending', acusd),
        credit(supply, 'ACUSD', 'circulation', acusd),
      ],
    }
  }
)

/** The chain confirmed: the tokens are gone and the customer has the dollars. */
export const burnConfirmed = defineTemplate(
  'conversion.burn.confirmed',
  ({ conversionId, customerId, usdAmount }: ConversionInput) => {
    const acusd = acusdFor(usdAmount)
    const customer = customerAccountCode(customerId)
    return {
      reference: conversionId,
      entries: [
        debit(customer, 'ACUSD', 'locked', acusd),
        credit(supply, 'ACUSD', 'pending', acusd),
        debit(reserve, 'USD', 'due', usdAmount),
        credit(customer, 'USD', 'available', usdAmount),
      ],
    }
  }
)
