import { ASSETS, type AssetCode } from '../money/assets'
import { formatDecimal } from '../money/decimal'
import type { Json } from '../shared/json'
import type { HoldReason } from './holds'
import type { ScreeningRequest } from './screening'

/**
 * The house rules of screening: what the product itself holds for a
 * person to look at. A rule adds a reason to hold. It never takes the
 * place of the provider, which screens every movement all the same.
 * They are pure, so the same request always gets the same answer and a
 * test needs no database.
 */

/**
 * The review limit of each asset that has one, in minor units. A
 * movement of more than this waits for a person, in either direction
 * and whatever a provider would say. An amount equal to the limit
 * passes.
 *
 * Half of the largest single withdrawal (src/domain/transfers/limits.ts):
 * at or over that cap the rule would never apply. The same count of the
 * stablecoin, which is worth a dollar each. Shares are not moved in or out, so they have no
 * limit here.
 */
export const SCREENING_REVIEW_LIMITS = {
  USD: 5_000_00n,
  ACUSD: 5_000_000000n,
} as const satisfies Partial<Record<AssetCode, bigint>>

/** The review limit of an asset in minor units, or null when it has none. */
export function reviewLimitFor(asset: AssetCode): bigint | null {
  return Object.hasOwn(SCREENING_REVIEW_LIMITS, asset)
    ? SCREENING_REVIEW_LIMITS[asset as keyof typeof SCREENING_REVIEW_LIMITS]
    : null
}

/**
 * The house rules by name, as a hold's details give it under `rule`,
 * and what each one says in words for ops.
 */
export const HOUSE_RULE_LABELS = {
  review_limit: 'Over the review limit of its asset',
} as const

export type HouseRule = keyof typeof HOUSE_RULE_LABELS

/** The words for a rule's name, or null for a name that is not a house rule. */
export function houseRuleLabel(rule: string): string | null {
  return Object.hasOwn(HOUSE_RULE_LABELS, rule)
    ? HOUSE_RULE_LABELS[rule as HouseRule]
    : null
}

/** What a rule found: why the movement waits, and facts for ops. */
export interface HouseRuleHit {
  reason: HoldReason
  /** Shown to ops only. Amounts are decimal strings. */
  details: { [key: string]: Json }
}

/**
 * Runs the house rules over a request. Null when none of them holds
 * it. The provider is asked either way.
 */
export function houseRuleFor(request: ScreeningRequest): HouseRuleHit | null {
  const limit = reviewLimitFor(request.asset)
  if (limit !== null && request.amount > limit) {
    return {
      reason: 'SCREENING_AMOUNT_LIMIT',
      details: {
        rule: 'review_limit' satisfies HouseRule,
        limit: formatDecimal(limit, ASSETS[request.asset].scale),
      },
    }
  }
  return null
}
