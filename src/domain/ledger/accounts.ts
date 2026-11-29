/**
 * Ledger accounts.
 *
 * A customer account holds what the platform owes one customer. A
 * platform account is the other side of those balances: the bank, the
 * stablecoin supply, the broker.
 *
 * Every account has a normal side. A balance grows with entries on that
 * side and shrinks with entries on the other, so a healthy balance reads
 * as a positive number whatever kind of account it is:
 *
 * - credit normal: what the platform owes (customer balances, reserves)
 * - debit normal: what the platform holds (cash at the bank, shares at
 *   the broker) and the stablecoin it has issued
 */
export const ACCOUNT_KINDS = ['customer', 'platform'] as const
export type AccountKind = (typeof ACCOUNT_KINDS)[number]

export const DIRECTIONS = ['debit', 'credit'] as const
export type Direction = (typeof DIRECTIONS)[number]

export interface AccountDefinition {
  readonly code: string
  readonly kind: AccountKind
  readonly normalSide: Direction
  /**
   * Whether a balance may go below zero. Never true for a customer. True
   * for a platform account whose balance is a net position that can
   * point either way.
   */
  readonly allowNegative: boolean
  readonly name: string
}

const platform = (
  code: string,
  normalSide: Direction,
  name: string,
  allowNegative = false
): AccountDefinition => ({
  code: `plat:${code}`,
  kind: 'platform',
  normalSide,
  allowNegative,
  name,
})

export const PLATFORM_ACCOUNTS = {
  /** Dollars at the partner bank: arriving (`pending`) and cleared (`available`). */
  bank: platform('bank', 'debit', 'Cash at the partner bank'),
  /** Dollars owed to holders of ACUSD: backing it (`reserved`) or on the way out (`due`). */
  reserve: platform('reserve', 'credit', 'Stablecoin reserve'),
  /** ACUSD that exists (`circulation`) or is being minted or burned (`pending`). */
  circulation: platform('circulation', 'debit', 'Stablecoin supply'),
  /** ACUSD held at addresses outside the platform (`circulation`). */
  external: platform('external', 'credit', 'Stablecoin held outside'),
  /** Shares the broker holds for customers (`available`). */
  broker: platform('broker', 'debit', 'Shares at the broker'),
  /**
   * Dollars the broker owes the platform for fills, net (`due`). It is
   * negative when the platform owes the broker.
   */
  clearing: platform('clearing', 'debit', 'Broker settlement', true),
} as const satisfies Record<string, AccountDefinition>

export type PlatformAccountKey = keyof typeof PLATFORM_ACCOUNTS

const CUSTOMER_PREFIX = 'cust:'

/** A prefix, a colon and a short lowercase id: cust:<uuid>, plat:bank. */
export const ACCOUNT_CODE_PATTERN = /^(cust|plat):[a-z0-9][a-z0-9_-]{0,62}$/

export function isAccountCode(value: string) {
  return ACCOUNT_CODE_PATTERN.test(value)
}

/** The ledger account of one customer. */
export function customerAccountCode(customerId: string): string {
  const code = `${CUSTOMER_PREFIX}${customerId.toLowerCase()}`
  if (!isAccountCode(code)) {
    throw new RangeError('Not a valid customer id for a ledger account')
  }
  return code
}

export function customerAccount(customerId: string): AccountDefinition {
  return {
    code: customerAccountCode(customerId),
    kind: 'customer',
    normalSide: 'credit',
    allowNegative: false,
    name: 'Customer',
  }
}

export function isCustomerAccountCode(code: string) {
  return code.startsWith(CUSTOMER_PREFIX) && isAccountCode(code)
}

/** The rules of a known account: any customer, or a seeded platform one. */
export function accountDefinition(code: string): AccountDefinition {
  if (isCustomerAccountCode(code)) {
    return customerAccount(code.slice(CUSTOMER_PREFIX.length))
  }
  const found = Object.values(PLATFORM_ACCOUNTS).find(
    (account) => account.code === code
  )
  if (!found) throw new RangeError(`Unknown ledger account: ${code}`)
  return found
}

/** How much an entry changes a balance kept on `normalSide`. */
export function balanceDelta(
  entry: { direction: Direction; amount: bigint },
  normalSide: Direction
): bigint {
  return entry.direction === normalSide ? entry.amount : -entry.amount
}
