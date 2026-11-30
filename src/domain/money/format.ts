import { getAsset, type AssetDefinition } from './assets'
import { formatDecimal, rescale } from './decimal'

/**
 * Amounts for people to read: "$1,234.50", "−$173.50", "1.50 ACUSD",
 * "$22.3K".
 *
 * - A loss carries a real minus sign (U+2212), not a hyphen.
 * - A value that shows as zero has no sign: "$0.00", never "−$0.00".
 * - The amount is rounded as a bigint first. Intl then gets the result as
 *   an exact decimal string and writes it in the locale's digits,
 *   grouping and decimal mark. It has nothing left to round, and no
 *   value passes through the number type.
 * - The compact form is rounded once, by Intl, from the exact value.
 *
 * For the plain decimal strings the API sends, use toDecimalString.
 */
export const MINUS_SIGN = '−'

export interface FormatMoneyOptions {
  /** BCP 47 locale for the digits, the grouping and the decimal mark. */
  locale?: string
  /**
   * `negative` (default) marks losses only, `always` also marks gains
   * with a plus, and `never` shows the magnitude alone.
   */
  sign?: 'negative' | 'always' | 'never'
  /**
   * Short form such as $22.3K, rounded once. An amount the locale does
   * not shorten shows in whole units, such as $487.
   */
  compact?: boolean
  /** Fewest decimals shown. Defaults to the asset's setting. */
  minDecimals?: number
  /** Most decimals shown; the rest is rounded half up. */
  maxDecimals?: number
}

const DEFAULT_LOCALE = 'en-US'

/**
 * Intl reads a numeric string as an exact decimal only in engines that
 * have Intl.NumberFormat v3 (ES2023). Older engines turn the string into
 * a float first, which would lose digits. Such an engine fails this check
 * and gets the bigint path, which writes the decimals as ASCII text.
 */
const PAST_FLOAT_RANGE = '9007199254740993'

const intlTakesExactDecimals =
  new Intl.NumberFormat('en-US', { useGrouping: false }).format(
    PAST_FLOAT_RANGE
  ) === PAST_FLOAT_RANGE

const formats = new Map<string, Intl.NumberFormat>()

function numberFormat(locale: string, options: Intl.NumberFormatOptions) {
  const key = `${locale} ${JSON.stringify(options)}`
  let format = formats.get(key)
  if (!format) {
    format = new Intl.NumberFormat(locale, options)
    formats.set(key, format)
  }
  return format
}

/** Intl types a numeric string this way. The text is a plain decimal. */
const exact = (text: string) => text as Intl.StringNumericLiteral

function decimalMark(locale: string) {
  return (
    numberFormat(locale, { minimumFractionDigits: 1 })
      .formatToParts(0n)
      .find((part) => part.type === 'decimal')?.value ?? '.'
  )
}

const least = (a: number, b: number) => (a < b ? a : b)

function signFor(
  negative: boolean,
  isZero: boolean,
  mode: FormatMoneyOptions['sign']
) {
  if (isZero || mode === 'never') return ''
  if (negative) return MINUS_SIGN
  return mode === 'always' ? '+' : ''
}

function withUnit(asset: AssetDefinition, sign: string, digits: string) {
  return asset.symbol
    ? `${sign}${asset.symbol}${digits}`
    : `${sign}${digits} ${asset.code}`
}

/**
 * Writes an already rounded magnitude with `maxDecimals` decimals, with
 * trailing zeros dropped down to `minDecimals`.
 */
function plainDigits(
  locale: string,
  shown: bigint,
  minDecimals: number,
  maxDecimals: number
) {
  const text = formatDecimal(shown, maxDecimals)
  if (intlTakesExactDecimals) {
    // The text has exactly maxDecimals decimals, so Intl rounds nothing
    return numberFormat(locale, {
      minimumFractionDigits: minDecimals,
      maximumFractionDigits: maxDecimals,
    }).format(exact(text))
  }
  const [whole, fraction = ''] = text.split('.')
  const kept = fraction.replace(/0+$/, '').padEnd(minDecimals, '0')
  return (
    numberFormat(locale, { maximumFractionDigits: 0 }).format(BigInt(whole)) +
    (kept ? decimalMark(locale) + kept : '')
  )
}

/**
 * The short form of a magnitude, rounded once, half up. It has one
 * decimal when Intl shortens it ("22.3K") and whole units when it does
 * not ("487"). Where Intl starts to shorten depends on the locale.
 */
function compactDigits(locale: string, magnitude: bigint, scale: number) {
  if (!intlTakesExactDecimals) {
    // Only bigints here. When Intl shortens the whole units, a tenth of
    // its unit is at least 100 units and every tie is a whole number, so
    // cutting the decimals first does not change its half up rounding.
    // When it does not shorten them, the amount is rounded half up to
    // whole units once, and Intl writes that number as it is.
    const shorter = numberFormat(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    const cut = shorter.formatToParts(rescale(magnitude, scale, 0, 'down'))
    if (cut.some((part) => part.type === 'compact')) {
      return cut.map((part) => part.value).join('')
    }
    return shorter.format(rescale(magnitude, scale, 0, 'half-up'))
  }
  // halfExpand on a magnitude is half up, the display rule of ADR 0003.
  // It is the default; it is named so the rule shows here.
  const text = exact(formatDecimal(magnitude, scale))
  const parts = numberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
    roundingMode: 'halfExpand',
  }).formatToParts(text)
  if (parts.some((part) => part.type === 'compact')) {
    return parts.map((part) => part.value).join('')
  }
  return numberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 0,
    roundingMode: 'halfExpand',
  }).format(text)
}

export function formatMoney(
  amount: bigint,
  asset: string | AssetDefinition,
  options: FormatMoneyOptions = {}
): string {
  const definition = typeof asset === 'string' ? getAsset(asset) : asset
  const locale = options.locale ?? DEFAULT_LOCALE
  const negative = amount < 0n
  const magnitude = negative ? -amount : amount

  if (options.compact) {
    // Shows as 0 when it is under half a unit, since a shortened value
    // is at least a thousand
    const isZero = rescale(magnitude, definition.scale, 0, 'half-up') === 0n
    return withUnit(
      definition,
      signFor(negative, isZero, options.sign),
      compactDigits(locale, magnitude, definition.scale)
    )
  }

  const maxDecimals = least(
    options.maxDecimals ?? definition.display.maxDecimals,
    definition.scale
  )
  const minDecimals = least(
    options.minDecimals ?? definition.display.minDecimals,
    maxDecimals
  )
  const shown = rescale(magnitude, definition.scale, maxDecimals, 'half-up')

  return withUnit(
    definition,
    signFor(negative, shown === 0n, options.sign),
    plainDigits(locale, shown, minDecimals, maxDecimals)
  )
}
