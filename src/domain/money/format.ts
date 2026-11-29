import { getAsset, type AssetDefinition } from './assets'
import { formatDecimal, rescale } from './decimal'

/**
 * Amounts for people to read: "$1,234.50", "−$173.50", "1.50 ACUSD",
 * "$22.3K".
 *
 * - A loss carries a real minus sign (U+2212), not a hyphen.
 * - A value that shows as zero has no sign: "$0.00", never "−$0.00".
 * - Digits are grouped by Intl from a bigint, and the decimals are
 *   placed as text, so no value passes through the number type.
 *
 * For the plain decimal strings the API sends, use toDecimalString.
 */
export const MINUS_SIGN = '−'

export interface FormatMoneyOptions {
  /** BCP 47 locale for digit grouping and the decimal mark. */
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

const groupers = new Map<string, Intl.NumberFormat>()
const compacters = new Map<string, Intl.NumberFormat>()
const decimalMarks = new Map<string, string>()

function grouper(locale: string) {
  let format = groupers.get(locale)
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 })
    groupers.set(locale, format)
  }
  return format
}

function compacter(locale: string) {
  let format = compacters.get(locale)
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    compacters.set(locale, format)
  }
  return format
}

function decimalMark(locale: string) {
  let mark = decimalMarks.get(locale)
  if (!mark) {
    mark =
      new Intl.NumberFormat(locale, { minimumFractionDigits: 1 })
        .formatToParts(0n)
        .find((part) => part.type === 'decimal')?.value ?? '.'
    decimalMarks.set(locale, mark)
  }
  return mark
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
      compacter(locale).format(whole)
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
  const [whole, fraction = ''] = formatDecimal(shown, maxDecimals).split('.')
  const kept = fraction.replace(/0+$/, '').padEnd(minDecimals, '0')
  const digits =
    grouper(locale).format(BigInt(whole)) +
    (kept ? decimalMark(locale) + kept : '')

  return withUnit(
    definition,
    signFor(negative, shown === 0n, options.sign),
    digits
  )
}
