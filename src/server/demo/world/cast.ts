import 'server-only'

import { priceBand } from '~domain/market/walk'
import type { BusinessDetailsInput } from '~domain/business/details'
import type { InstrumentSymbol } from '~domain/money/assets'
import type { OnboardingAnswers } from '~domain/onboarding/answers'

/**
 * Who and what the demo world holds, as data: the made-up customers
 * that give every ops queue its work, and the amounts of Jordan Lee's
 * history. The stories that use them are in build.ts.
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
  'mila',
  'mara',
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
      'An order and a conversion that are no longer polled, and a deposit the bank kept a fee from',
  },
  {
    key: 'ines',
    id: 'world_ines_moreau',
    name: 'Ines Moreau',
    email: 'ines.moreau@example.org',
    leaves:
      'A withdrawal whose first outbox event died while screening was down',
  },
  {
    key: 'mila',
    id: 'world_mila_brandt',
    name: 'Mila Brandt',
    email: 'mila.brandt@example.org',
    leaves:
      'A business application whose company differs from the register, for a reviewer',
  },
  {
    key: 'mara',
    id: 'world_mara_lind',
    name: 'Mara Lind',
    email: 'mara.lind@example.org',
    leaves:
      'An ACUSD send to a provider the Travel Rule vendor cannot reach, for a reviewer',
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

const HOLDING = {
  shareBps: 5_000,
  control: null,
  isSeniorManager: false,
  politicallyExposed: false,
  throughCompany: false,
} as const

/** What Mila Brandt, who owns half of it, sends for Example Freight. */
export const MILA_BUSINESS: BusinessDetailsInput = {
  company: 'example_freight',
  applicant: { country: 'DE', authority: 'director', ...HOLDING },
  people: [{ person: 'ivo_lund', isDirector: false, ...HOLDING }],
}

/** What Dana Ortiz's business has to spend: one deposit that settled. */
export const DANA_DEPOSIT = 2_400_00n

/** Kofi Mensah's own wallet, made up. */
export const KOFI_WALLET = {
  label: 'Cold wallet',
  address: '0x5eed000000000000000000000000000000000c0f',
} as const

/** Mara Lind's account at a provider that is not on the list, made up. */
export const MARA_WALLET = {
  label: 'Exchange account',
  address: '0x5eed000000000000000000000000000000000a11',
} as const

/** The address a stranger saved in Casey Wells's account, made up. */
export const STRANGER_WALLET = {
  label: 'New wallet',
  address: '0x5eed000000000000000000000000000000000bad',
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
  settledDeposits: [3_000_00n, 800_00n],
  /** A deposit the bank sent back before it settled. */
  returnedDeposit: 250_13n,
  /**
   * Bought with a limit at the top of the price band (fillingLimit),
   * filled. A market order could be rejected when a long mock delay
   * lets the price leave its buffer; a limit at the top never is.
   */
  filledBuys: [
    { symbol: 'ACME', quantity: 2n * SHARE },
    { symbol: 'ORBT', quantity: 10n * SHARE },
  ],
  /**
   * A limit below the price band (neverFillingLimit): open until it
   * expires, a day after it was placed.
   */
  openBuy: { symbol: 'NOVA', quantity: 4n * SHARE },
  /**
   * Dollars converted to ACUSD, confirmed. The demo's largest
   * conversion. Every tour spends 25.00 of the ACUSD, and every visitor
   * is the same Jordan, so this is 80 tours between two resets.
   */
  mint: 2_000_00n,
  /** A bank withdrawal that settled. */
  settledWithdrawal: 150_00n,
  /** A bank withdrawal parked after the bank stayed down. */
  parkedWithdrawal: 90_17n,
} as const

/** The amounts of the other customers' stories. */
export const QUEUE_STORIES = {
  tomas: { deposit: 900_00n, heldWithdrawal: 640_66n },
  priya: { lateReturnedDeposit: 600_14n, withdrawal: 560_00n },
  kofi: { deposit: 400_00n, mint: 300_00n, send: 120_170000n },
  elena: {
    deposit: 600_00n,
    /** The bank keeps 1.00 of it (statementOutcomes). */
    depositWithFee: 310_18n,
    stuckBuy: { symbol: 'NOVA', quantity: 5n * SHARE },
    stuckMint: 250_00n,
  },
  ines: { deposit: 700_00n, withdrawal: 320_00n },
  mara: { deposit: 300_00n, mint: 200_00n, send: 85_000000n },
  /** What a stranger sent from the account: one left, and one was stopped. */
  casey: { gone: 350_000000n, stopped: 480_000000n },
} as const

/** A credit on the bank's statement that no record of ours fits. */
export const UNKNOWN_CREDIT = {
  direction: 'in',
  amount: 75_00n,
  description: 'Incoming payment, no reference',
} as const

/**
 * A buy limit at the top of the price band. Every price the simulated
 * market reaches is at or below it, so the mock broker fills it in the
 * first moment it acts, whatever the delay.
 */
export const fillingLimit = (symbol: InstrumentSymbol): bigint =>
  priceBand(symbol).high

/**
 * A buy limit just below the price band. No price the simulated market
 * reaches meets it, so the order stays open until it expires.
 */
export const neverFillingLimit = (symbol: InstrumentSymbol): bigint =>
  priceBand(symbol).low - 1n
