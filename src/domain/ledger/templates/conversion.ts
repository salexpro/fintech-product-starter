import { ASSETS } from '../../money/assets'
import { rescale } from '../../money/decimal'
import { customerAccountCode, PLATFORM_ACCOUNTS } from '../accounts'
import { credit, debit } from '../journal'
import { defineTemplate } from './template'

/**
 * Conversion between dollars and ACUSD, one to one.
 *
 * Buying ACUSD mints it, and selling ACUSD burns it. Both run in four
 * steps so a failure at any point has a journal to undo:
 *
 *   lock -> reserve -> submit -> confirm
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

/** The locked dollars move into the reserve that will back the new ACUSD. */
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

/** The mint was sent to the chain: the ACUSD is pending and due to the customer. */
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
