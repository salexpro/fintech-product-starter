/**
 * Amount helpers that work on decimal strings.
 *
 * Amounts reach the interface as plain decimal strings such as
 * "1234567.891234". Turning one into a number would round large or
 * precise values, so the helpers below group, cut, round and compare the
 * digits as text, with bigint where arithmetic is needed.
 *
 * A value is always written with "." as the decimal point and no
 * grouping, whatever a locale shows. That is the form the API takes.
 */
export const MINUS_SIGN = '−'

const DEFAULT_LOCALE = 'en-US'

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

export interface AmountLocale {
  /** The decimal mark the locale writes, such as "." or ",". */
  decimal: string
  /** Groups the digits of a whole number: "1234567" to "1,234,567". */
  group: (digits: string) => string
}

const amountLocales = new Map<string, AmountLocale>()

/**
 * How a locale writes an amount, always with the digits 0 to 9. It comes
 * from Intl, so it knows a locale that groups only from five digits
 * (pt-PT) or in lakhs (en-IN). The whole part is grouped from a bigint.
 */
export function amountLocale(locale: string = DEFAULT_LOCALE): AmountLocale {
  let found = amountLocales.get(locale)
  if (!found) {
    const whole = new Intl.NumberFormat(locale, {
      numberingSystem: 'latn',
      maximumFractionDigits: 0,
    })
    const decimal =
      new Intl.NumberFormat(locale, {
        numberingSystem: 'latn',
        minimumFractionDigits: 1,
      })
        .formatToParts(0n)
        .find((part) => part.type === 'decimal')?.value ?? '.'
    found = { decimal, group: (digits) => whole.format(BigInt(digits)) }
    amountLocales.set(locale, found)
  }
  return found
}

/** A value an amount field holds: "", "0", "12", "12." or "12.5". */
const FIELD_VALUE = /^(0|[1-9]\d*)(?:\.(\d*))?$/

/**
 * The text an amount field shows for its value: the whole part grouped
 * and the locale's decimal mark, such as "1,234.5" in en-US or "1.234,5"
 * in de-DE. A half typed "12." keeps its mark. Anything that is not a
 * field value is shown as given.
 */
export function formatAmountInput(value: string, locale?: string): string {
  const match = FIELD_VALUE.exec(value)
  if (!match) return value
  const [, whole, fraction] = match
  const { decimal, group } = amountLocale(locale)
  return group(whole) + (fraction === undefined ? '' : decimal + fraction)
}

/** Whether `value` is one an amount field holds, such as "12." or "". */
export function isAmountInputValue(value: string): boolean {
  return value === '' || FIELD_VALUE.test(value)
}

/** Drops leading zeros and puts a 0 before a leading point. */
function tidyAmount(text: string): string {
  const point = text.indexOf('.')
  const whole = (point === -1 ? text : text.slice(0, point)).replace(
    /^0+(?=\d)/,
    ''
  )
  return point === -1 ? whole : `${whole || '0'}${text.slice(point)}`
}

/**
 * Applies typed text to the value of an amount field. `start` and `end`
 * mark the part of `value` the text replaces; they count digits and the
 * point, not group marks. `text` is one "," or "." or a run of digits.
 *
 * - "," and "." both mean the decimal point, whatever the locale. A typed
 *   mark is never read as grouping: the field adds grouping itself.
 * - A second point is refused.
 * - A digit that would make more than `maxDecimals` decimals is refused,
 *   and so is a point that would. Digits already there are never cut.
 * - With no decimals allowed, a point is taken only at the end and no
 *   digit after it, so "10,5" cannot become 105.
 * - Anything else, such as a letter, a sign or a space, is refused.
 *
 * Returns the new value, or null when the edit is refused.
 */
export function typeAmount(
  value: string,
  start: number,
  end: number,
  text: string,
  maxDecimals: number
): string | null {
  const head = value.slice(0, start)
  const tail = value.slice(end)
  let next: string
  if (/^\d+$/.test(text)) {
    next = head + text + tail
  } else if (text === '.' || text === ',') {
    if (head.includes('.') || tail.includes('.')) return null
    next = `${head}.${tail}`
  } else {
    return null
  }
  const point = next.indexOf('.')
  if (point !== -1 && next.length - point - 1 > Math.max(0, maxDecimals)) {
    return null
  }
  return tidyAmount(next)
}

/**
 * Removes the part of an amount field's value between `start` and `end`.
 * Removing the point joins the digits on either side of it.
 */
export function deleteAmount(value: string, start: number, end: number) {
  return tidyAmount(value.slice(0, start) + value.slice(end))
}

/** The value to keep once the field loses focus: "12." becomes "12". */
export function finishAmount(value: string): string {
  return value.endsWith('.') ? value.slice(0, -1) : value
}

export type PastedAmount =
  { ok: true; value: string } | { ok: false; reason: 'ambiguous' | 'invalid' }

// A whole part grouped by threes with one group character, or not at all
const GROUPED = /^\d{1,3}(?:(?<group>[.,' ])\d{3})?(?:\k<group>\d{3})*$/
// Indian grouping: 12,34,567
const LAKH = /^\d{1,2}(?:,\d{2})*,\d{3}$/

// What is around the number: a run without digits, marks or spaces at
// each end, then the number itself
const AROUND =
  /^(?<lead>[^\d\s.,'\u2019]*)\s*(?<number>.*?)\s*(?<trail>[^\d\s.,'\u2019]*)$/su

// Signs for a part of a unit: cent, fullwidth cent, mill, pfennig, ganda
const SUBUNIT_SIGNS = new Set([
  '\u00a2',
  '\uffe0',
  '\u20a5',
  '\u20b0',
  '\u09fb',
])

// Letters before $, £ or ¥ that name a place, as locale data writes
// them for a currency: US$, R$, HK$, MOP$. The list is fixed, because
// letters before a symbol also count: M$ is thousands of pesos, MM$
// millions and MUS$ thousands of US dollars.
//
// Six symbols that locale data does write are left out, because their
// letters also read as an amount: B$, G$, L$, L£ and T$ (billion, lakh,
// trillion) and KA$ (a thousand A$). A test walks every locale the
// engine has and fails on a symbol that is in neither group.
const PREFIXED_SYMBOLS = new Set([
  'A$',
  'AR$',
  'AU$',
  'AUD$',
  'BB$',
  'BD$',
  'BM$',
  'BN$',
  'BR$',
  'BS$',
  'BZ$',
  'C$',
  'CA$',
  'CI$',
  'CL$',
  'CN\u00a5',
  'CO$',
  'CU$',
  'CUC$',
  'DO$',
  'EC$',
  'EG\u00a3',
  'E\u00a3',
  'F$',
  'FJ$',
  'FK\u00a3',
  'GB\u00a3',
  'GY$',
  'HK$',
  'J$',
  'JM$',
  'JP\u00a5',
  'KY$',
  'MOP$',
  'MX$',
  'N$',
  'NT$',
  'NZ$',
  'NZD$',
  'R$',
  'RD$',
  'S$',
  'SB$',
  'SD\u00a3',
  'SI$',
  'SR$',
  'S\u00a3',
  'TT$',
  'UK\u00a3',
  'US$',
  'UY$',
  'WS$',
])

// The ISO 4217 codes the engine knows. An engine without
// Intl.supportedValuesOf knows none, and a paste with a code is refused
const CURRENCY_CODES = new Set(
  typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('currency')
    : []
)
// The code of the Lao kip. "1.5 lak" is also a way to write 1.5 lakh,
// a hundred and fifty thousand
CURRENCY_CODES.delete('LAK')

/** Whether `text`, found at one end of a paste, names a currency only. */
function isCurrencyMarker(text: string, currency: string | undefined) {
  if (text === '') return true
  if (
    currency !== undefined &&
    /^[A-Za-z]{3,}$/.test(currency) &&
    (text === currency.toUpperCase() || text === currency.toLowerCase())
  ) {
    return true
  }
  if (/^\p{Sc}$/u.test(text)) return !SUBUNIT_SIGNS.has(text)
  if (/^(?:[A-Z]{3}|[a-z]{3})$/.test(text)) {
    return CURRENCY_CODES.has(text.toUpperCase())
  }
  return PREFIXED_SYMBOLS.has(text)
}

export interface ReadPastedAmountOptions {
  /**
   * The code of the field's own asset, such as "ACUSD". It may also mark
   * the amount, even though it is not an ISO code.
   */
  currency?: string
}

/**
 * Reads an amount that was pasted, dropped or filled in, in any common
 * style: "1,234.56", "1.234,56", "1 234,56", "1'234.56", "$1,234.56 USD".
 *
 * - At each end there may be one currency marker, with or without a
 *   space. A marker is one of:
 *   - a currency symbol such as $, € or ₹, but not a sign for a part of
 *     a unit (¢, ￠, ₥, ₰, ৻);
 *   - a three letter ISO 4217 code in upper or lower case, such as USD
 *     or eur, that the engine lists in Intl.supportedValuesOf. An engine
 *     without that list accepts no codes. LAK is not taken, because
 *     "lak" also spells lakh;
 *   - a symbol with letters for a place before $, £ or ¥, from a fixed
 *     list: US$, R$, CA$, A$, HK$ and the like. Other letters before a
 *     symbol are refused, because M$, MM$ and MUS$ are how some reports
 *     write thousands and millions;
 *   - the `currency` option, in upper or lower case.
 * - Any other letters or signs refuse the paste: "$22.3K", "1.2M",
 *   "22,3 mil", "99¢", "50 cents", "1.2万", but also "12 zł" or "5 kr".
 *   Retyping costs less than reading a word as nothing.
 * - Spaces (also no-break and thin ones) and apostrophes are grouping.
 * - The last "." or "," is the decimal point when that character occurs
 *   once. Otherwise every "." and "," is grouping.
 * - One mark with exactly three digits after it and one to three before
 *   it, such as "1,234" or "1.234", could be either. It is refused, at
 *   any number of decimals, rather than guessed.
 * - Groups must agree: one group character, groups of three, or the
 *   Indian 12,34,567 form.
 * - Extra decimals are cut, never rounded.
 * - Signs and exponents are refused.
 */
export function readPastedAmount(
  text: string,
  maxDecimals: number,
  { currency }: ReadPastedAmountOptions = {}
): PastedAmount {
  const around = AROUND.exec(text.trim())?.groups
  if (
    !around ||
    !isCurrencyMarker(around.lead, currency) ||
    !isCurrencyMarker(around.trail, currency)
  ) {
    return { ok: false, reason: 'invalid' }
  }
  const body = around.number
    .replace(/[\u0020\u00a0\u2009\u202f]/g, ' ')
    .replace(/\u2019/g, "'")
  if (!/^[\d.,' ]+$/.test(body) || !/\d/.test(body)) {
    return { ok: false, reason: 'invalid' }
  }
  const at = Math.max(body.lastIndexOf('.'), body.lastIndexOf(','))
  const single = at !== -1 && body.indexOf(body[at]) === at
  const whole = single ? body.slice(0, at) : body
  const fraction = single ? body.slice(at + 1) : ''
  if (single && /^[1-9]\d{0,2}$/.test(whole) && /^\d{3}$/.test(fraction)) {
    return { ok: false, reason: 'ambiguous' }
  }
  if (
    !/^\d*$/.test(fraction) ||
    (whole !== '' && !GROUPED.test(whole) && !LAKH.test(whole))
  ) {
    return { ok: false, reason: 'invalid' }
  }
  const digits = whole.replace(/\D/g, '').replace(/^0+(?=\d)/, '') || '0'
  const kept = fraction.slice(0, Math.max(0, maxDecimals))
  return { ok: true, value: kept ? `${digits}.${kept}` : digits }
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
  /**
   * BCP 47 locale for the grouping and the decimal mark. The digits stay
   * 0 to 9. Defaults to en-US.
   */
  locale?: string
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
  { minDecimals = 0, maxDecimals, locale }: FormatAmountOptions = {}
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
  const { decimal, group } = amountLocale(locale)
  return {
    sign: isZero ? 0 : parts.negative ? -1 : 1,
    digits: group(whole) + (fraction ? decimal + fraction : ''),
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
    // Only bigints here. When Intl shortens the whole units, a tenth of
    // its unit is at least 100 units and every tie is a whole number, so
    // cutting the decimals first does not change its half up rounding.
    // When it does not shorten them, the value is rounded half up to
    // whole units once, and Intl writes that number as it is.
    const cut = compactOne.formatToParts(BigInt(whole))
    if (cut.some((part) => part.type === 'compact')) {
      return cut.map((part) => part.value).join('')
    }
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
