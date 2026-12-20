import { AmountDisplay } from '@acme/ui'
import { amountDisplayOf } from '~components/ops/holds/holds-query'

/**
 * An amount of the ledger, as the rest of the console shows amounts:
 * digits grouped, with the decimals the asset shows. Every asset shows
 * as many decimals as it has, so nothing is rounded.
 */
export function LedgerAmount({
  amount,
  asset,
}: {
  amount: string
  asset: string
}) {
  return <AmountDisplay value={amount} {...amountDisplayOf(asset)} />
}
