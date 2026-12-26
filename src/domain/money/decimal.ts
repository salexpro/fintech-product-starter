/**
 * Exact decimal arithmetic on bigint.
 *
 * A value is an integer count of minor units plus a scale, the number of
 * decimal places those units stand for. Nothing here uses the number
 * type for a value, so nothing here can round by accident.
 */
export type MoneyErrorCode =
  | 'INVALID_FORMAT'
  | 'TOO_MANY_DECIMALS'
  | 'NEGATIVE_NOT_ALLOWED'
  | 'OUT_OF_RANGE'
  | 'INVALID_SCALE'
  | 'DIVISION_BY_ZERO'
  | 'INVALID_WEIGHTS'
  | 'ASSET_MISMATCH'

export class MoneyError extends Error {
  override name = 'MoneyError'

  constructor(
    readonly code: MoneyErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** The database column is numeric(38,0), so this is the widest value. */
export const MAX_DIGITS = 38

/** More than any asset or price here needs, and a guard against typos. */
export const MAX_SCALE = 18

const MAX_MINOR_UNITS = 10n ** BigInt(MAX_DIGITS) - 1n

// Optional minus, an integer part with no leading zeros, and an optional
// fraction. No plus sign, exponent, spaces or digit grouping.
const DECIMAL_PATTERN = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/

export function assertScale(scale: number) {
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE) {
    throw new MoneyError(
      'INVALID_SCALE',
      `Scale must be a whole number from 0 to ${MAX_SCALE}`
    )
  }
}

export function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent)
}

export interface ParseOptions {
  /** Accept a leading minus. Off by default: most inputs are amounts. */
  signed?: boolean
}

/**
 * Reads a decimal string as minor units. It never rounds: a value with
 * more decimals than the scale is an error, not a shorter number.
 */
export function parseDecimal(
  text: string,
  scale: number,
  options: ParseOptions = {}
): bigint {
  assertScale(scale)
  const match = typeof text === 'string' ? DECIMAL_PATTERN.exec(text) : null
  if (!match) {
    throw new MoneyError(
      'INVALID_FORMAT',
      'Expected a plain decimal such as 12.34'
    )
  }
  const [, minus, whole, fraction = ''] = match
  if (fraction.length > scale) {
    throw new MoneyError(
      'TOO_MANY_DECIMALS',
      `Expected at most ${scale} decimal places`
    )
  }
  const units = BigInt(whole + fraction.padEnd(scale, '0'))
  if (units > MAX_MINOR_UNITS) {
    throw new MoneyError('OUT_OF_RANGE', 'The value is too large')
  }
  if (minus === '') return units
  if (!options.signed) {
    throw new MoneyError(
      'NEGATIVE_NOT_ALLOWED',
      'Expected a value that is not negative'
    )
  }
  if (units === 0n) {
    throw new MoneyError('INVALID_FORMAT', 'Zero does not take a minus sign')
  }
  return -units
}

/**
 * Writes minor units as a decimal string with exactly `scale` decimals,
 * the form the API sends and stores: 1050n at scale 2 is "10.50".
 */
export function formatDecimal(units: bigint, scale: number): string {
  assertScale(scale)
  const digits = (units < 0n ? -units : units)
    .toString()
    .padStart(scale + 1, '0')
  const split = digits.length - scale
  const text =
    scale === 0 ? digits : `${digits.slice(0, split)}.${digits.slice(split)}`
  return units < 0n ? `-${text}` : text
}

/** A decimal, and no more than any of these bounds, in minor units. */
export function atMost(
  value: string,
  scale: number,
  bounds: readonly bigint[]
): string {
  const least = bounds.reduce(
    (units, bound) => (bound < units ? bound : units),
    parseDecimal(value, scale)
  )
  return formatDecimal(least, scale)
}

/**
 * How a division that does not come out even picks its result.
 *
 * - `up`: away from zero
 * - `down`: toward zero
 * - `ceil`: toward positive infinity
 * - `floor`: toward negative infinity
 * - `half-up`: to the nearest, ties away from zero
 * - `half-even`: to the nearest, ties to the even neighbour
 */
export type RoundingMode =
  'up' | 'down' | 'ceil' | 'floor' | 'half-up' | 'half-even'

/** numerator / denominator as a whole number, rounded as asked. */
export function divide(
  numerator: bigint,
  denominator: bigint,
  rounding: RoundingMode
): bigint {
  if (denominator === 0n) {
    throw new MoneyError('DIVISION_BY_ZERO', 'Cannot divide by zero')
  }
  // Work with a positive denominator so the sign lives in the numerator.
  const n = denominator < 0n ? -numerator : numerator
  const d = denominator < 0n ? -denominator : denominator
  const truncated = n / d
  const remainder = n % d
  if (remainder === 0n) return truncated

  const negative = n < 0n
  const awayFromZero = negative ? truncated - 1n : truncated + 1n
  switch (rounding) {
    case 'down':
      return truncated
    case 'up':
      return awayFromZero
    case 'ceil':
      return negative ? truncated : awayFromZero
    case 'floor':
      return negative ? awayFromZero : truncated
    case 'half-up':
    case 'half-even': {
      const twice = (negative ? -remainder : remainder) * 2n
      if (twice > d) return awayFromZero
      if (twice < d) return truncated
      if (rounding === 'half-up') return awayFromZero
      return truncated % 2n === 0n ? truncated : awayFromZero
    }
  }
}

/** Moves a value to another scale. Going to fewer decimals has to round. */
export function rescale(
  units: bigint,
  fromScale: number,
  toScale: number,
  rounding: RoundingMode
): bigint {
  assertScale(fromScale)
  assertScale(toScale)
  if (toScale >= fromScale) return units * pow10(toScale - fromScale)
  return divide(units, pow10(fromScale - toScale), rounding)
}

/** A price or conversion rate: `value` at `scale` decimals. */
export interface Rate {
  readonly value: bigint
  readonly scale: number
}

export function parseRate(text: string, scale: number): Rate {
  return { value: parseDecimal(text, scale), scale }
}

/**
 * units (at fromScale) times a rate, as minor units at toScale. The
 * product is exact; only the final step to toScale can round, and the
 * caller says how.
 */
export function multiplyUnitsByRate(
  units: bigint,
  fromScale: number,
  rate: Rate,
  toScale: number,
  rounding: RoundingMode
): bigint {
  assertScale(fromScale)
  assertScale(rate.scale)
  assertScale(toScale)
  const product = units * rate.value
  const shift = toScale - fromScale - rate.scale
  return shift >= 0
    ? product * pow10(shift)
    : divide(product, pow10(-shift), rounding)
}

/**
 * Splits `total` in proportion to `weights` without losing a unit: the
 * parts always add up to the total. Each part gets its whole share
 * first. The units left over go one each to the parts with the largest
 * remainders, and to the earlier part on a tie.
 */
export function allocateUnits(
  total: bigint,
  weights: readonly bigint[]
): bigint[] {
  if (weights.length === 0 || weights.some((weight) => weight < 0n)) {
    throw new MoneyError(
      'INVALID_WEIGHTS',
      'Weights must be a non-empty list of values that are not negative'
    )
  }
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0n)
  if (weightSum === 0n) {
    throw new MoneyError('INVALID_WEIGHTS', 'At least one weight must be set')
  }

  const negative = total < 0n
  const amount = negative ? -total : total
  const parts = weights.map((weight) => (amount * weight) / weightSum)
  const remainders = weights.map((weight) => (amount * weight) % weightSum)

  let left = amount - parts.reduce((sum, part) => sum + part, 0n)
  const order = weights
    .map((_, index) => index)
    .sort((a, b) => {
      if (remainders[a] === remainders[b]) return a - b
      return remainders[a] > remainders[b] ? -1 : 1
    })
  for (const index of order) {
    if (left === 0n) break
    parts[index] += 1n
    left -= 1n
  }

  return negative ? parts.map((part) => -part) : parts
}
