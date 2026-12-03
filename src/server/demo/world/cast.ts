import 'server-only'

import type { OnboardingAnswers } from '~domain/onboarding/answers'

/**
 * Who and what the demo world holds, as data: the made-up customers
 * that give every ops queue its work, and the amounts of Jordan Lee's
 * history. The stories that use them are in jordan.ts and queues.ts.
 *
 * Everyone here is made up. The customers below are not personas:
 * they have no password and no authenticator, so nobody can sign in
 * as them. They exist only so that a reviewer, an admin and an auditor
 * find work waiting.
 */

/** A customer of the world who is not a persona. */
export interface WorldCustomer {
  /** Short name, used in the code and the tests. */
  key: WorldCustomerKey
  /** The user id. Fixed, so every build gives the same one. */
  id: string
  name: string
  email: string
  /** What they leave for staff. */
  leaves: string
}

export const WORLD_CUSTOMER_KEYS = [
  'noor',
  'tomas',
  'priya',
  'kofi',
  'elena',
  'ines',
] as const
export type WorldCustomerKey = (typeof WORLD_CUSTOMER_KEYS)[number]

export const WORLD_CUSTOMERS: readonly WorldCustomer[] = [
  {
    key: 'noor',
    id: 'world_noor_haddad',
    name: 'Noor Haddad',
    email: 'noor.haddad@example.org',
    leaves: 'An identity application the check sent to a reviewer',
  },
  {
    key: 'tomas',
    id: 'world_tomas_varga',
    name: 'Tomas Varga',
    email: 'tomas.varga@example.org',
    leaves: 'A bank withdrawal that screening holds for review',
  },
  {
    key: 'priya',
    id: 'world_priya_nair',
    name: 'Priya Nair',
    email: 'priya.nair@example.org',
    leaves:
      'A deposit the bank sent back after it settled, parked because the money was spent',
  },
  {
    key: 'kofi',
    id: 'world_kofi_mensah',
    name: 'Kofi Mensah',
    email: 'kofi.mensah@example.org',
    leaves:
      'An ACUSD send parked after the custodian stayed down for every try',
  },
  {
    key: 'elena',
    id: 'world_elena_ruiz',
    name: 'Elena Ruiz',
    email: 'elena.ruiz@example.org',
    leaves:
      'An order and a conversion that are no longer polled, each waiting for a person',
  },
  {
    key: 'ines',
    id: 'world_ines_moreau',
    name: 'Ines Moreau',
    email: 'ines.moreau@example.org',
    leaves:
      'A withdrawal whose first outbox event died while screening was down',
  },
]

export function worldCustomer(key: WorldCustomerKey): WorldCustomer {
  const found = WORLD_CUSTOMERS.find((customer) => customer.key === key)
  if (!found) throw new Error(`There is no world customer ${key}`)
  return found
}

/** What Noor Haddad answers on the onboarding form. */
export const NOOR_ANSWERS: OnboardingAnswers = {
  residenceCountry: 'PT',
  employmentStatus: 'self_employed',
  sourceOfFunds: 'business_income',
  politicallyExposed: false,
  expectedActivity: null,
}

/** Kofi Mensah's own wallet, made up. */
export const KOFI_WALLET = {
  label: 'Cold wallet',
  address: '0x5eed000000000000000000000000000000000c0f',
} as const

const SHARE = 1_000_000n

/**
 * Jordan Lee's history, in minor units. Dollars are cents, shares
 * have six decimals. The magic endings of the mock providers decide
 * two of them: .13 cents makes the bank send a deposit back before it
 * settles, and .17 keeps the bank down for every try of a payout.
 */
export const JORDAN_STORY = {
  /** Two deposits that settled, from checking and from savings. */
  settledDeposits: [1_200_00n, 800_00n],
  /** A deposit the bank sent back before it settled. */
  returnedDeposit: 250_13n,
  /** Bought at the market, filled. */
  marketBuy: { symbol: 'ACME', quantity: 2n * SHARE },
  /** Bought with a limit at the top of the price band, filled. */
  limitBuy: { symbol: 'ORBT', quantity: 10n * SHARE },
  /** A limit below every price the market reaches: open until it expires. */
  openBuy: { symbol: 'NOVA', quantity: 4n * SHARE },
  /** Dollars converted to ACUSD, confirmed. */
  mint: 200_00n,
  /** A bank withdrawal that settled. */
  settledWithdrawal: 150_00n,
  /** A bank withdrawal parked after the bank stayed down. */
  parkedWithdrawal: 90_17n,
} as const

/** The amounts of the made-up customers' stories. */
export const QUEUE_STORIES = {
  tomas: { deposit: 900_00n, heldWithdrawal: 640_66n },
  priya: { lateReturnedDeposit: 600_14n, withdrawal: 560_00n },
  kofi: { deposit: 400_00n, mint: 300_00n, send: 120_170000n },
  elena: {
    deposit: 600_00n,
    stuckBuy: { symbol: 'NOVA', quantity: 5n * SHARE },
    stuckMint: 250_00n,
  },
  ines: { deposit: 700_00n, withdrawal: 320_00n },
} as const
