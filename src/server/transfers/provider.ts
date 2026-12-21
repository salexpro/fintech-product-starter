import 'server-only'

import { eq } from 'drizzle-orm'

import type { CounterpartyKind } from '~domain/compliance/screening'
import type { Executor } from '~server/db/client'
import { withdrawalDestinations } from '~server/db/schema'
import { custodyProvider } from '~server/providers/custody'
import { railsProvider } from '~server/providers/rails'

import { fundingAccountNumber } from './funding-accounts'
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
  /**
   * Why, for `returned` and `failed`, as the provider says it. Not yet
   * a reason code: the handler maps it (reasonFromProvider).
   */
  reason?: string
}

function bankProvider(transfer: Transfer): TransferProvider {
  const { fundingSourceId } = transfer
  if (!fundingSourceId) {
    // The table's CHECK does not let this row exist
    throw new Error(`Bank transfer ${transfer.id} names no funding source`)
  }
  return {
    // Screening is given the account number, which a real provider
    // reads, and never the app's id for the linked account
    counterparty: {
      kind: 'bank_account',
      reference: fundingAccountNumber(fundingSourceId),
    },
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

/**
 * A send of ACUSD to an address. The address is read from the
 * destination row, which is never deleted and whose address never
 * changes. Whether the customer has removed it is asked before the send
 * is handed over (clear.ts, and onTransferCleared in handlers.ts). A send
 * handed over before the removal still goes to it, and this still
 * finds the address to ask about it.
 */
async function chainProvider(
  db: Executor,
  transfer: Transfer
): Promise<TransferProvider> {
  const { destinationId } = transfer
  if (!destinationId) {
    // The table's CHECK does not let this row exist
    throw new Error(`Transfer ${transfer.id} on chain names no destination`)
  }
  const [destination] = await db
    .select({ address: withdrawalDestinations.address })
    .from(withdrawalDestinations)
    .where(eq(withdrawalDestinations.id, destinationId))
  if (!destination) {
    throw new Error(`Transfer ${transfer.id} names a destination that is gone`)
  }
  const { address } = destination
  return {
    counterparty: { kind: 'chain_address', reference: address },
    submit: ({ key, now }) =>
      custodyProvider.get().send({
        key,
        transferId: transfer.id,
        asset: 'ACUSD',
        amount: transfer.amount,
        address,
        now,
      }),
    async status(reference, now) {
      const send = await custodyProvider.get().getSend(reference, now)
      switch (send.status) {
        case 'pending':
          return { status: 'pending' }
        case 'confirmed':
          return { status: 'settled' }
        case 'failed':
          return { status: 'failed', reason: send.reason }
      }
    },
  }
}

/** The provider that carries a transfer, by its rail. */
export async function providerOf(
  db: Executor,
  transfer: Transfer
): Promise<TransferProvider> {
  return transfer.rail === 'bank'
    ? bankProvider(transfer)
    : chainProvider(db, transfer)
}
