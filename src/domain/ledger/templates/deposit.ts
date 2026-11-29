import { customerAccountCode, PLATFORM_ACCOUNTS } from '../accounts'
import { credit, debit } from '../journal'
import { defineTemplate } from './template'

/**
 * A bank deposit in dollars. The customer sees the money as pending
 * until the bank says it has settled, and only then can spend it.
 */
export interface DepositInput {
  transferId: string
  customerId: string
  /** Cents. */
  amount: bigint
}

const bank = PLATFORM_ACCOUNTS.bank.code

/**
 * The bank accepted the transfer. Nothing is spendable yet.
 * Revert it when the bank returns the transfer before it settles.
 */
export const depositInitiated = defineTemplate(
  'deposit.initiated',
  ({ transferId, customerId, amount }: DepositInput) => ({
    reference: transferId,
    entries: [
      debit(bank, 'USD', 'pending', amount),
      credit(customerAccountCode(customerId), 'USD', 'pending', amount),
    ],
  })
)

/**
 * The money arrived: pending becomes available on both sides.
 * Revert it when the bank returns the transfer after it settled.
 */
export const depositSettled = defineTemplate(
  'deposit.settled',
  ({ transferId, customerId, amount }: DepositInput) => {
    const customer = customerAccountCode(customerId)
    return {
      reference: transferId,
      entries: [
        debit(customer, 'USD', 'pending', amount),
        credit(customer, 'USD', 'available', amount),
        debit(bank, 'USD', 'available', amount),
        credit(bank, 'USD', 'pending', amount),
      ],
    }
  }
)
