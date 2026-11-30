import { z } from 'zod'

import { ASSETS, type AssetCode } from '~domain/money/assets'
import { MoneyError, parseDecimal } from '~domain/money/decimal'
import { checkTransferAmount } from '~domain/transfers/limits'
import type { TransferAsset, TransferKind } from '~domain/transfers/transfer'

/**
 * What the deposit and withdraw forms check before anything is sent.
 * The same limits and the same sentences as the server, from the same
 * domain functions, so a person meets a refusal under the field instead
 * of after a round trip. The server checks again on the write.
 */
export function transferFormSchema(
  kind: TransferKind,
  asset: TransferAsset = 'USD'
) {
  const { scale } = ASSETS[asset]
  return z.object({
    amount: z.string().superRefine((value, context) => {
      if (value.trim() === '') {
        context.addIssue({ code: 'custom', message: 'Enter an amount.' })
        return
      }
      let units: bigint
      try {
        units = parseDecimal(value, scale)
      } catch (error) {
        if (!(error instanceof MoneyError)) throw error
        context.addIssue({
          code: 'custom',
          message: `Enter an amount with at most ${scale} decimals.`,
        })
        return
      }
      const check = checkTransferAmount(kind, asset, units)
      if (!check.ok)
        context.addIssue({ code: 'custom', message: check.message })
    }),
    fundingSourceId: z.string().min(1, { error: 'Choose an account.' }),
  })
}

export type TransferFormValues = z.output<ReturnType<typeof transferFormSchema>>

/** How an asset is written in the interface: its symbol and decimals. */
export function displayOfAsset(code: string, scale: number) {
  if (!(code in ASSETS)) {
    return { symbol: undefined, minDecimals: scale, maxDecimals: scale }
  }
  const known = ASSETS[code as AssetCode]
  return {
    symbol: 'symbol' in known ? known.symbol : undefined,
    ...known.display,
  }
}

/** The first message for each field of a failed check, by dotted path. */
export function issuesOf(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[]
}): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of error.issues) {
    const path = issue.path.map(String).join('.')
    if (!(path in errors)) errors[path] = issue.message
  }
  return errors
}
