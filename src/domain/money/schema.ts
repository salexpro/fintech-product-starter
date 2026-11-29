import { z } from 'zod'

import { getAsset, isAssetCode, type AssetCode } from './assets'
import { MoneyError, parseDecimal } from './decimal'

/** An asset code the product knows. */
export const assetCodeSchema = z
  .string()
  .refine(isAssetCode, { error: 'Unknown asset' })
  .transform((code) => code as AssetCode)

/**
 * A positive amount of `asset` sent as a decimal string, parsed to
 * minor units. Numbers are refused on purpose: JSON numbers are floats.
 */
export function amountSchema(asset: AssetCode) {
  const { scale } = getAsset(asset)
  return z.string().transform((text, ctx) => {
    try {
      const amount = parseDecimal(text, scale)
      if (amount > 0n) return amount
      ctx.addIssue({ code: 'custom', message: 'Must be more than zero' })
    } catch (error) {
      if (!(error instanceof MoneyError)) throw error
      ctx.addIssue({ code: 'custom', message: error.message })
    }
    return z.NEVER
  })
}
