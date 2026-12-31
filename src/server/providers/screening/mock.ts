import 'server-only'

import type { WatchList } from '~domain/compliance/hold-details'
import type { ProviderReviewReason } from '~domain/compliance/holds'
import type { CounterpartyKind } from '~domain/compliance/screening'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { Json } from '~domain/shared/json'

import {
  defineMagicAmounts,
  mockStore,
  type MagicAmounts,
  type MockStore,
} from '../mock'
import type {
  ScreeningPort,
  ScreeningProviderRequest,
  ScreeningVerdict,
} from './port'

/**
 * The mock screening provider. It clears every movement except the two
 * kinds below, so both paths of a flow can be walked on a laptop:
 *
 * - a magic amount, which a person types to ask for a review
 * - a counterparty on a short watch list
 *
 * It is deterministic: the same movement always gets the same answer.
 * docs/providers/screening.md prints both tables from the objects here.
 */

/**
 * The amounts that ask for a review. For an asset with cents, such as
 * dollars, it is an amount that ends in 66 cents.
 */
export const screeningMagicAmounts = defineMagicAmounts([
  {
    endsWith: '66',
    outcome: 'review',
    description:
      'Screening asks for a review. The movement waits for a person in ops.',
  },
])

/**
 * The same for an asset with six decimals, where nobody types the last
 * two digits: an amount that ends in .66 also asks for a review.
 */
export const screeningMagicAmountsSixDecimals = defineMagicAmounts([
  ...screeningMagicAmounts.rules,
  {
    endsWith: '660000',
    outcome: 'review',
    description:
      'The same, for an amount typed with two decimals, such as 25.66.',
  },
])

/** The table that applies to amounts with this many decimals. */
export function screeningMagicAmountsFor(
  scale: number
): MagicAmounts<'review'> {
  return scale === 6 ? screeningMagicAmountsSixDecimals : screeningMagicAmounts
}

/** One entry of the mock's watch list. */
export interface WatchedCounterparty {
  kind: CounterpartyKind
  /** The whole reference, as the flow hands it to screening. */
  reference: string
  /** The name the made-up list has for it. Shown to ops on the hold. */
  listedAs: string
  /** What kind of list that is. Shown to ops as well. */
  list: WatchList
}

/**
 * The watch list of the mock. Every entry is made up: the numbers
 * belong to no bank and the addresses to no chain. A movement to or
 * from one of them asks for a review.
 */
export const WATCHED_COUNTERPARTIES: readonly WatchedCounterparty[] = [
  {
    kind: 'bank_account',
    reference: '9900000001',
    listedAs: 'Example Imports',
    list: 'sanctions',
  },
  {
    kind: 'bank_account',
    reference: '9900000002',
    listedAs: 'Example Collections',
    list: 'law_enforcement',
  },
  {
    kind: 'chain_address',
    reference: '0xbad0000000000000000000000000000000000001',
    listedAs: 'Example Giveaway',
    list: 'fraud_reports',
  },
  {
    kind: 'chain_address',
    reference: '0xbad0000000000000000000000000000000000002',
    listedAs: 'Example Mixer',
    list: 'sanctions',
  },
]

const normal = (reference: string) => reference.trim().toLowerCase()

/** The watch list entry a counterparty matches, or null. */
export function watchedCounterparty(
  counterparty: ScreeningProviderRequest['counterparty']
): WatchedCounterparty | null {
  if (counterparty === null) return null
  return (
    WATCHED_COUNTERPARTIES.find(
      (entry) =>
        entry.kind === counterparty.kind &&
        normal(entry.reference) === normal(counterparty.reference)
    ) ?? null
  )
}

/** What the mock decides, before it gives the check a reference. */
type MockFinding =
  | { outcome: 'clear' }
  | {
      outcome: 'review'
      reason: ProviderReviewReason
      details: { [key: string]: Json }
    }

/**
 * The mock's whole judgement, as a pure function. The watch list comes
 * first: a watched counterparty is the narrower finding, and it is what
 * a reviewer should read when both apply.
 */
export function mockScreeningFinding(
  request: Pick<ScreeningProviderRequest, 'asset' | 'amount' | 'counterparty'>
): MockFinding {
  const watched = watchedCounterparty(request.counterparty)
  if (watched) {
    return {
      outcome: 'review',
      reason: 'SCREENING_COUNTERPARTY_WATCHED',
      details: {
        matched: 'counterparty',
        listedAs: watched.listedAs,
        list: watched.list,
      },
    }
  }
  const { scale } = ASSETS[request.asset]
  if (screeningMagicAmountsFor(scale).outcomeOf(request.amount) === 'review') {
    return {
      outcome: 'review',
      reason: 'SCREENING_PROVIDER_REVIEW',
      details: { matched: 'magic_amount' },
    }
  }
  return { outcome: 'clear' }
}

/** What the mock remembers of one check. Plain JSON. */
interface MockScreeningCheck {
  subjectType: string
  subjectId: string
  asset: string
  /** A decimal string with every decimal of the asset. */
  amount: string
  outcome: 'clear' | 'review'
  reason: ProviderReviewReason | null
  details: { [key: string]: Json }
}

export interface MockScreeningOptions {
  /** Where the checks are kept. Defaults to the shared mock store. */
  store?: MockStore<MockScreeningCheck>
}

export function createMockScreening(
  options: MockScreeningOptions = {}
): ScreeningPort {
  const store = options.store ?? mockStore<MockScreeningCheck>('screening')

  return {
    async screen(request): Promise<ScreeningVerdict> {
      const finding = mockScreeningFinding(request)
      // Kept under the key of the call, as a vendor keeps a case. A
      // repeated call gets the first check back and makes no second.
      const check = await store.create({
        reference: `mock_scr_${crypto.randomUUID()}`,
        idempotencyKey: request.key,
        data: {
          subjectType: request.subject.type,
          subjectId: request.subject.id,
          asset: request.asset,
          amount: formatDecimal(request.amount, ASSETS[request.asset].scale),
          outcome: finding.outcome,
          reason: finding.outcome === 'review' ? finding.reason : null,
          details: finding.outcome === 'review' ? finding.details : {},
        },
      })
      const { reference, data } = check
      if (data.outcome === 'review' && data.reason !== null) {
        return {
          outcome: 'review',
          reason: data.reason,
          reference,
          details: data.details,
        }
      }
      return { outcome: 'clear', reference }
    },
  }
}
