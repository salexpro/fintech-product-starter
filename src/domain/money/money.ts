import { getAsset, type AssetCode } from './assets'
import {
  allocateUnits,
  formatDecimal,
  MoneyError,
  multiplyUnitsByRate,
  parseDecimal,
  type ParseOptions,
  type Rate,
  type RoundingMode,
} from './decimal'

/** An amount of one asset, in that asset's minor units. */
export interface Money {
  readonly amount: bigint
  readonly asset: AssetCode
}

export function money(amount: bigint, asset: AssetCode): Money {
  return { amount, asset }
}

export function zero(asset: AssetCode): Money {
  return { amount: 0n, asset }
}

/** Reads a decimal string from the API, such as "10.50", as Money. */
export function parseMoney(
  text: string,
  asset: AssetCode,
  options?: ParseOptions
): Money {
  return { amount: parseDecimal(text, getAsset(asset).scale, options), asset }
}

/** The decimal string the API sends: every decimal of the asset, no symbol. */
export function toDecimalString(value: Money): string {
  return formatDecimal(value.amount, getAsset(value.asset).scale)
}

function assertSameAsset(a: Money, b: Money) {
  if (a.asset !== b.asset) {
    throw new MoneyError(
      'ASSET_MISMATCH',
      `Cannot combine ${a.asset} with ${b.asset}`
    )
  }
}

export function add(a: Money, b: Money): Money {
  assertSameAsset(a, b)
  return { amount: a.amount + b.amount, asset: a.asset }
}

export function subtract(a: Money, b: Money): Money {
  assertSameAsset(a, b)
  return { amount: a.amount - b.amount, asset: a.asset }
}

export function negate(value: Money): Money {
  return { amount: -value.amount, asset: value.asset }
}

/** -1 when a is smaller, 1 when it is larger, 0 when they are equal. */
export function compare(a: Money, b: Money): -1 | 0 | 1 {
  assertSameAsset(a, b)
  if (a.amount === b.amount) return 0
  return a.amount < b.amount ? -1 : 1
}

export function isZero(value: Money) {
  return value.amount === 0n
}

export function isPositive(value: Money) {
  return value.amount > 0n
}

export function isNegative(value: Money) {
  return value.amount < 0n
}

/**
 * Converts through a rate into another asset: an amount of `value.asset`
 * times `rate` (target units per source unit) gives `to`. The rounding
 * mode is required because the caller knows who should bear the
 * remainder. See notional.ts for the rule on trades.
 */
export function multiplyByRate(
  value: Money,
  rate: Rate,
  to: AssetCode,
  rounding: RoundingMode
): Money {
  return {
    amount: multiplyUnitsByRate(
      value.amount,
      getAsset(value.asset).scale,
      rate,
      getAsset(to).scale,
      rounding
    ),
    asset: to,
  }
}

/** Splits an amount by weights. The parts always add up to the amount. */
export function allocate(value: Money, weights: readonly bigint[]): Money[] {
  return allocateUnits(value.amount, weights).map((amount) => ({
    amount,
    asset: value.asset,
  }))
}
