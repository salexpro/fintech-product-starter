import type {
  ConversionButtonFacts,
  ConversionDirection,
} from '~domain/conversions/conversion'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal, parseDecimal, rescale } from '~domain/money/decimal'

/**
 * The convert form, turned into the facts its button's state is worked
 * out from. Pure. Amounts stay bigints and decimal strings.
 */
export interface ConvertFormValues {
  direction: ConversionDirection
  /** Dollars, as typed. May be empty or end in a point. */
  amount: string
}

const USD_SCALE = ASSETS.USD.scale
const ACUSD_SCALE = ASSETS.ACUSD.scale

/** The typed amount in cents, or null when it is empty or not one. */
export function readCents(text: string): bigint | null {
  const finished = text.endsWith('.') ? text.slice(0, -1) : text
  if (finished === '') return null
  try {
    return parseDecimal(finished, USD_SCALE)
  } catch {
    return null
  }
}

export interface FormBalance {
  asset: { code: string }
  available: string
}

/**
 * What the customer can convert, in cents. ACUSD is counted down to
 * the cent below, because a conversion is priced in whole cents.
 */
export function availableCents(
  direction: ConversionDirection,
  balances: readonly FormBalance[]
): bigint {
  const code = direction === 'mint' ? 'USD' : 'ACUSD'
  const row = balances.find((balance) => balance.asset.code === code)
  if (!row) return 0n
  if (direction === 'mint') return parseDecimal(row.available, USD_SCALE)
  return rescale(
    parseDecimal(row.available, ACUSD_SCALE),
    ACUSD_SCALE,
    USD_SCALE,
    'down'
  )
}

export function conversionFacts(
  values: ConvertFormValues,
  context: {
    balances: readonly FormBalance[] | null
    mayConvert: boolean | null
    /** The balances failed to load, with nothing to show. */
    loadFailed?: boolean
    submitting: boolean
  }
): ConversionButtonFacts {
  return {
    direction: values.direction,
    mayConvert: context.mayConvert,
    loadFailed: context.loadFailed ?? false,
    loaded: context.balances !== null,
    cents: readCents(values.amount),
    available:
      context.balances === null
        ? null
        : availableCents(values.direction, context.balances),
    submitting: context.submitting,
  }
}

/** The amount available, as the field shows it: dollars with two decimals. */
export function availableText(
  direction: ConversionDirection,
  balances: readonly FormBalance[] | null
): string | undefined {
  if (balances === null) return undefined
  return formatDecimal(availableCents(direction, balances), USD_SCALE)
}

/** The body of the request. */
export function conversionRequestOf(values: ConvertFormValues) {
  const amount = values.amount.endsWith('.')
    ? values.amount.slice(0, -1)
    : values.amount
  return { direction: values.direction, amount }
}
