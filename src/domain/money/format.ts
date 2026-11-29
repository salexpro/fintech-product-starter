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
  /** Short form such as $22.3K. It drops the decimals. */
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
    const whole = rescale(magnitude, definition.scale, 0, 'half-up')
    return withUnit(
      definition,
      signFor(negative, whole === 0n, options.sign),
      numberFormat(locale, {
        notation: 'compact',
        maximumFractionDigits: 1,
      }).format(whole)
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
