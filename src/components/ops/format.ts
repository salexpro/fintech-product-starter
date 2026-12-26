import { ASSETS, isAssetCode } from '~domain/money/assets'
import { parseDecimal } from '~domain/money/decimal'
import { formatMoney } from '~domain/money/format'
import { durationInWords } from '~domain/shared/time-words'

/**
 * How the console writes times and amounts, in one place: short in a list,
 * whole on the page of a record.
 */

const full = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const thisYear = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const otherYear = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })

/** A time in full: "Dec 24, 2026, 1:15 AM". Nothing for none. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? iso : full.format(at)
}

/**
 * A time for a list, without what every row would repeat: "Dec 24, 1:15 AM",
 * and "Dec 24, 2025" for another year.
 */
export function formatListTime(iso: string, now = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  return (at.getFullYear() === now.getFullYear() ? thisYear : otherYear).format(
    at
  )
}

/** How long ago a time was: "6 hours", or "Just now" within a minute. */
export function waitedSince(iso: string, now: Date): string {
  const ms = now.getTime() - new Date(iso).getTime()
  return ms < 60_000 ? 'Just now' : durationInWords(ms)
}

/** An amount in a sentence or a title: "$6,000.00", "250.00 ACUSD". */
export const moneyInWords = (amount: string, asset: string): string =>
  isAssetCode(asset)
    ? formatMoney(parseDecimal(amount, ASSETS[asset].scale), asset)
    : `${amount} ${asset}`

/** How to write an amount of an asset: its symbol or code, and its decimals. */
export function amountDisplayOf(asset: string) {
  if (!isAssetCode(asset)) return { currency: asset, minDecimals: 0 }
  const known = ASSETS[asset]
  return 'symbol' in known
    ? { symbol: known.symbol, ...known.display }
    : { currency: asset, ...known.display }
}
