import { customerAccountCode, PLATFORM_ACCOUNTS } from '../accounts'
import { credit, debit, type Entry } from '../journal'
import { defineTemplate } from './template'

/**
 * A withdrawal: dollars to a bank account, or ACUSD to an address
 * outside the platform. The amount is locked the moment the customer
 * asks, so it cannot be spent twice while checks and the payout run.
 */
export interface WithdrawalInput {
  transferId: string
  customerId: string
  asset: 'USD' | 'ACUSD'
  /** Minor units of the asset. */
  amount: bigint
}

/** Where the value goes once it leaves the customer's balance. */
function destination(asset: WithdrawalInput['asset'], amount: bigint): Entry {
  return asset === 'USD'
    ? // Cash leaves the bank
      credit(PLATFORM_ACCOUNTS.bank.code, 'USD', 'available', amount)
    : // The tokens still exist, now at an outside address
      credit(PLATFORM_ACCOUNTS.external.code, 'ACUSD', 'circulation', amount)
}

/**
 * The customer asked: available becomes locked.
 * Revert it when the withdrawal is rejected, cancelled or fails.
 */
export const withdrawalLocked = defineTemplate(
  'withdrawal.locked',
  ({ transferId, customerId, asset, amount }: WithdrawalInput) => {
    const customer = customerAccountCode(customerId)
    return {
      reference: transferId,
      entries: [
        debit(customer, asset, 'available', amount),
        credit(customer, asset, 'locked', amount),
      ],
    }
  }
)

/**
 * The payout went through: the locked amount leaves the platform.
 * Revert it when a payout that looked final comes back.
 */
export const withdrawalSettled = defineTemplate(
  'withdrawal.settled',
  ({ transferId, customerId, asset, amount }: WithdrawalInput) => ({
    reference: transferId,
    entries: [
      debit(customerAccountCode(customerId), asset, 'locked', amount),
      destination(asset, amount),
    ],
  })
)
