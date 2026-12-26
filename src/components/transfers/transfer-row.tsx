import { AmountDisplay, cn } from '@acme/ui'
import { MovementIcon } from '~components/activity/MovementIcon'
import { displayOf } from '~components/balances/display'

import type { ApiTransfer } from './transfer-queries'

type RowFacts = Pick<
  ApiTransfer,
  'kind' | 'state' | 'asset' | 'amount' | 'fundingSource' | 'destination'
>

/** "0x5eed…0c0f": the ends of an address, which is what a person compares. */
const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`

/** The account or the address on the other side of a transfer. */
export function counterpartyOf(
  { fundingSource, destination }: RowFacts,
  { short = false }: { short?: boolean } = {}
): string {
  if (fundingSource) {
    return short
      ? fundingSource.label
      : `${fundingSource.label}, ending ${fundingSource.accountEnding}`
  }
  if (destination) {
    return short
      ? destination.label
      : `${destination.label}, ${shortAddress(destination.address)}`
  }
  return ''
}

/** Whether a transfer ended without happening: the money stayed. */
export const isVoid = ({ state }: Pick<ApiTransfer, 'state'>) =>
  state === 'returned' || state === 'failed'

/**
 * The amount of a transfer with its sign: plus for what comes in, minus
 * for what goes out. One that did not happen is struck through, and the
 * pill beside it says why.
 */
export function TransferAmount({ transfer }: { transfer: RowFacts }) {
  const { kind, asset, amount } = transfer
  return (
    <AmountDisplay
      value={kind === 'deposit' ? amount : `-${amount}`}
      currency={asset.code}
      {...displayOf(asset)}
      sign="always"
      className={cn(isVoid(transfer) && 'text-fg-subtle line-through')}
    />
  )
}

export function TransferIcon({ kind }: Pick<ApiTransfer, 'kind'>) {
  return <MovementIcon direction={kind === 'deposit' ? 'in' : 'out'} />
}

/** What a transfer is, in a word. */
export const transferWord = ({ kind }: Pick<ApiTransfer, 'kind'>) =>
  kind === 'deposit' ? 'Deposit' : 'Withdrawal'
