import { inDollars } from '../money/dollars'
import type { TransferKind } from '../transfers/transfer'

/**
 * How much a customer may move over time, by the level they are on.
 *
 * What leaves is one sum, to a bank and on chain together, with one ACUSD
 * for one dollar. What comes in is what comes from a bank. The smallest
 * and the largest amount of one transfer are another rule
 * (src/domain/transfers/limits.ts).
 */
export const LIMIT_LEVELS = [
  /** The first 30 days after the customer's checks passed. */
  'new',
  /** Everybody after that. */
  'standard',
  /** For a customer staff looked at. A second person agrees to it. */
  'raised',
] as const
export type LimitLevel = (typeof LIMIT_LEVELS)[number]

export const LEVEL_LABELS: Record<LimitLevel, string> = {
  new: 'New',
  standard: 'Standard',
  raised: 'Raised',
}

export const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The windows a limit is counted over. They roll: each ends now. They are
 * hours and not days of a calendar, so no time zone and no change of the
 * clocks makes one longer.
 */
export const LIMIT_WINDOWS = { day: DAY_MS, month: 30 * DAY_MS } as const
export type LimitWindow = keyof typeof LIMIT_WINDOWS

const usd = (dollars: bigint) => inDollars('USD', dollars * 100n)

/** The most that may move in each window, as a sum of dollars. */
export const LEVEL_LIMITS: Record<
  LimitLevel,
  Record<TransferKind, Record<LimitWindow, bigint>>
> = {
  new: {
    withdrawal: { day: usd(2_000n), month: usd(10_000n) },
    deposit: { day: usd(5_000n), month: usd(20_000n) },
  },
  standard: {
    withdrawal: { day: usd(10_000n), month: usd(50_000n) },
    deposit: { day: usd(25_000n), month: usd(100_000n) },
  },
  raised: {
    withdrawal: { day: usd(50_000n), month: usd(250_000n) },
    deposit: { day: usd(100_000n), month: usd(500_000n) },
  },
}

/** How long a customer is new, from the moment their checks passed. */
export const NEW_LEVEL_DAYS = 30

export interface LevelFacts {
  /** When the customer's checks passed. */
  verifiedAt: Date | null
  /** The level staff put them on. Null when nobody did: then time decides. */
  setLevel: LimitLevel | null
}

export interface LevelNow {
  level: LimitLevel
  /** What it turns into by itself, and when. Null for one that stays. */
  next: { level: LimitLevel; at: Date } | null
}

/** The level a customer is on. What staff set stays until staff change it. */
export function levelAt(facts: LevelFacts, now: Date): LevelNow {
  const { verifiedAt, setLevel } = facts
  if (setLevel !== null) return { level: setLevel, next: null }
  if (verifiedAt === null) return { level: 'new', next: null }
  const at = new Date(verifiedAt.getTime() + NEW_LEVEL_DAYS * DAY_MS)
  return now.getTime() < at.getTime()
    ? { level: 'new', next: { level: 'standard', at } }
    : { level: 'standard', next: null }
}
