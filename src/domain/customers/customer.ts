/**
 * A customer: the record the product keeps for a person who holds
 * money here. A user is who signs in, and lives with the identity
 * provider. A customer is what the ledger, the identity checks and the
 * flows point at. Staff are users without a customer record.
 */
export const CUSTOMER_STATUSES = [
  /** In good standing. What the customer may do depends on the rest. */
  'active',
  /** Held by staff or by a rule. The customer can look and cannot move money. */
  'restricted',
  /** The relationship has ended. The record and its history stay. */
  'closed',
] as const
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number]

/**
 * What the transitions log calls a customer, as its `aggregate_type`.
 * Every change of a customer's status is a row there, the first one
 * when the customer is opened.
 */
export const CUSTOMER_AGGREGATE_TYPE = 'customer'

export function isCustomerStatus(value: unknown): value is CustomerStatus {
  return (
    typeof value === 'string' &&
    (CUSTOMER_STATUSES as readonly string[]).includes(value)
  )
}

/** The codes the API answers with when the caller is not a customer. */
export const CUSTOMER_ERROR_CODES = {
  /** The signed-in user has no customer record, as with staff. */
  required: 'CUSTOMER_REQUIRED',
} as const

export type CustomerErrorCode =
  (typeof CUSTOMER_ERROR_CODES)[keyof typeof CUSTOMER_ERROR_CODES]

/** The part of a customer the rules look at. */
export interface CustomerFacts {
  status: CustomerStatus
  /**
   * When the identity checks passed. Null until they do, and until
   * then the customer cannot move money.
   */
  verifiedAt: Date | null
}

/** Whether the customer's identity checks have passed. */
export function isVerified(customer: Pick<CustomerFacts, 'verifiedAt'>) {
  return customer.verifiedAt !== null
}
