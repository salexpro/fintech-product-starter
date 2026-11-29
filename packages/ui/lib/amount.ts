/**
 * Amount helpers that work on decimal strings.
 *
 * Amounts reach the interface as plain decimal strings such as
 * "1234567.891234". Turning one into a number would round large or
 * precise values, so the helpers below group, cut, round and compare the
 * digits as text, with bigint where arithmetic is needed.
 */
export const MINUS_SIGN = '−'

export interface DecimalParts {
  negative: boolean
  /** Digits before the decimal point, without leading zeros. */
  whole: string
  /** Digits after the decimal point, possibly empty. */
  fraction: string
}

const PLAIN_DECIMAL = /^([-+−]?)(\d+)(?:\.(\d*))?$/

/** Splits a plain decimal string, or returns null for anything else. */
export function splitDecimal(value: string): DecimalParts | null {
  const match = PLAIN_DECIMAL.exec(value.trim())
  if (!match) return null
  const [, sign, whole, fraction = ''] = match
  return {
    negative: sign === '-' || sign === MINUS_SIGN,
    whole: whole.replace(/^0+(?=\d)/, ''),
    fraction,
  }
}

/** "1234567" becomes "1,234,567". */
export function groupDigits(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * Cleans what a person typed or pasted into an amount field: keeps the
 * digits and the first decimal point, drops leading zeros and cuts the
 * decimals to `maxDecimals`. Extra decimals are cut, never rounded, so
 * the field cannot show more than was typed.
 */
export function sanitizeAmount(text: string, maxDecimals: number): string {
  const cleaned = text.replace(/[^\d.]/g, '')
  const point = cleaned.indexOf('.')
  if (point === -1 || maxDecimals <= 0) {
    const whole = point === -1 ? cleaned : cleaned.slice(0, point)
    return whole.replace(/^0+(?=\d)/, '')
  }
  const whole = cleaned.slice(0, point).replace(/^0+(?=\d)/, '') || '0'
  const fraction = cleaned
    .slice(point + 1)
    .replace(/\./g, '')
    .slice(0, maxDecimals)
  return `${whole}.${fraction}`
}

/** Groups the digits of a value the person is still typing. */
export function groupAmountInput(value: string): string {
  const point = value.indexOf('.')
  if (point === -1) return groupDigits(value)
  return groupDigits(value.slice(0, point)) + value.slice(point)
}

/** Cuts a decimal string to at most `maxDecimals` decimals, rounding down. */
export function truncateDecimals(value: string, maxDecimals: number): string {
  const parts = splitDecimal(value)
  if (!parts) return value
  const fraction = parts.fraction.slice(0, Math.max(0, maxDecimals))
  const text = fraction ? `${parts.whole}.${fraction}` : parts.whole
  return parts.negative && /[1-9]/.test(text) ? `-${text}` : text
}

/** Compares two plain decimal strings. Returns null if either is not one. */
export function compareDecimals(a: string, b: string): -1 | 0 | 1 | null {
  const left = splitDecimal(a)
  const right = splitDecimal(b)
  if (!left || !right) return null
  const width = Math.max(left.fraction.length, right.fraction.length)
  const units = (parts: DecimalParts) => {
    const magnitude = BigInt(parts.whole + parts.fraction.padEnd(width, '0'))
    return parts.negative ? -magnitude : magnitude
  }
  const x = units(left)
  const y = units(right)
  if (x === y) return 0
  return x < y ? -1 : 1
}

export interface FormatAmountOptions {
  /** Fewest decimals shown. Defaults to 0. */
  minDecimals?: number
  /** Most decimals shown; the rest is rounded half up. Defaults to all. */
  maxDecimals?: number
}

export interface FormattedAmount {
  /** -1 for a loss, 1 for a gain, 0 when the shown value is zero. */
  sign: -1 | 0 | 1
  /** Grouped digits without a sign, such as "1,234.50". */
  digits: string
}

/** Groups and rounds a decimal string for display. */
export function formatAmount(
  value: string,
  { minDecimals = 0, maxDecimals }: FormatAmountOptions = {}
): FormattedAmount | null {
  const parts = splitDecimal(value)
  if (!parts) return null

  let { whole, fraction } = parts
  if (maxDecimals !== undefined && fraction.length > maxDecimals) {
    // Round half up on the digits: keep one extra digit and carry.
    const kept = BigInt(whole + fraction.slice(0, maxDecimals))
    const roundUp = fraction.charCodeAt(maxDecimals) >= 53 // '5'
    const rounded = (roundUp ? kept + 1n : kept)
      .toString()
      .padStart(maxDecimals + 1, '0')
    whole = rounded.slice(0, rounded.length - maxDecimals)
    fraction = maxDecimals > 0 ? rounded.slice(-maxDecimals) : ''
  }
  fraction = fraction.replace(/0+$/, '').padEnd(minDecimals, '0')

  const isZero = !/[1-9]/.test(whole + fraction)
  return {
    sign: isZero ? 0 : parts.negative ? -1 : 1,
    digits: groupDigits(whole) + (fraction ? `.${fraction}` : ''),
  }
}

/**
 * Intl reads a numeric string as an exact decimal only in engines that
 * have Intl.NumberFormat v3 (ES2023). Older engines turn the string into
 * a float first. Such an engine fails this check, and the helpers that
 * hand Intl a string keep a bigint path for it.
 */
const PAST_FLOAT_RANGE = '9007199254740993'

const intlTakesExactDecimals =
  new Intl.NumberFormat('en-US', { useGrouping: false }).format(
    PAST_FLOAT_RANGE
  ) === PAST_FLOAT_RANGE

// halfExpand on a magnitude is half up, the rule for every amount shown
const compactOne = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
  roundingMode: 'halfExpand',
})
const compactWhole = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 0,
  roundingMode: 'halfExpand',
})

function compactDigits({ whole, fraction }: DecimalParts) {
  if (!intlTakesExactDecimals) {
    // Whole units as a bigint, then Intl shortens those
    const roundUp = fraction.charCodeAt(0) >= 53 // '5'
    return compactOne.format(BigInt(whole) + (roundUp ? 1n : 0n))
  }
  const exact = (
    fraction ? `${whole}.${fraction}` : whole
  ) as Intl.StringNumericLiteral
  const parts = compactOne.formatToParts(exact)
  if (parts.some((part) => part.type === 'compact')) {
    return parts.map((part) => part.value).join('')
  }
  return compactWhole.format(exact)
}

/**
 * A short form such as "22.3K", rounded once, half up, from the exact
 * value. A value under a thousand shows in whole units, such as "487".
 */
export function formatCompactAmount(value: string): FormattedAmount | null {
  const parts = splitDecimal(value)
  if (!parts) return null
  // Under half a unit it shows as 0, which takes no sign
  const isZero = parts.whole === '0' && !(parts.fraction.charCodeAt(0) >= 53)
  return {
    sign: isZero ? 0 : parts.negative ? -1 : 1,
    digits: compactDigits(parts),
  }
}
