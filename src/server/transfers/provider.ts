import 'server-only'

import type { CounterpartyKind } from '~domain/compliance/screening'
import { railsProvider } from '~server/providers/rails'

import type { Transfer } from './moves'

/**
 * The provider of a transfer, in one shape for every rail, so the
 * handlers do not ask which rail they are on.
 */
export interface TransferProvider {
  /** Who is on the other side, for screening. */
  counterparty: { kind: CounterpartyKind; reference: string } | null
  /** Hands the transfer over. `key` is the idempotency key of the call. */
  submit(call: { key: string; now: Date }): Promise<{ reference: string }>
  /** Where the transfer stands at `now`. */
  status(reference: string, now: Date): Promise<TransferProviderStatus>
}

export interface TransferProviderStatus {
  status: 'pending' | 'settled' | 'returned' | 'failed'
  /** Why, for `returned` and `failed`, as a reason code. */
  reason?: string
}

function bankProvider(transfer: Transfer): TransferProvider {
  const { fundingSourceId } = transfer
  if (!fundingSourceId) {
    // The table's CHECK does not let this row exist
    throw new Error(`Bank transfer ${transfer.id} names no funding source`)
  }
  return {
    counterparty: { kind: 'bank_account', reference: fundingSourceId },
    submit({ key, now }) {
      const rails = railsProvider.get()
      const input = {
        key,
        transferId: transfer.id,
        asset: 'USD' as const,
        amount: transfer.amount,
        fundingSourceId,
        now,
      }
      return transfer.kind === 'deposit'
        ? rails.submitDeposit(input)
        : rails.submitPayout(input)
    },
    status: (reference, now) => railsProvider.get().getTransfer(reference, now),
  }
}

/** The provider that carries a transfer, by its rail. */
export function providerOf(transfer: Transfer): TransferProvider {
  if (transfer.rail === 'bank') return bankProvider(transfer)
  throw new Error(`Transfers by ${transfer.rail} are not offered yet`)
}
