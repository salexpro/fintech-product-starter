/**
 * Times in words, for the zone of the person who reads: "Today, 1:26 AM",
 * "Yesterday", "Dec 23", "Dec 23, 2025". A year is written when it is not
 * this one.
 */

export interface WhenOptions {
  /** With the hour. */
  withTime?: boolean
  /** The zone to write in. The one of this machine unless given. */
  timeZone?: string
  locale?: string
}

const DAY_MS = 24 * 60 * 60 * 1000

const DEFAULT_LOCALE = 'en-US'

const formats = new Map<string, Intl.DateTimeFormat>()

function format(locale: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale} ${JSON.stringify(options)}`
  let found = formats.get(key)
  if (!found) {
    found = new Intl.DateTimeFormat(locale, options)
    formats.set(key, found)
  }
  return found
}

/** The date, without "Today". What a server can write as well as a browser. */
export function dateWords(
  at: Date,
  now: Date,
  { withTime = false, timeZone, locale = DEFAULT_LOCALE }: WhenOptions = {}
): string {
  const yearOf = (date: Date) =>
    format(locale, { year: 'numeric', timeZone }).format(date)
  return format(locale, {
    month: 'short',
    day: 'numeric',
    ...(yearOf(at) === yearOf(now) ? {} : { year: 'numeric' }),
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
    timeZone,
  }).format(at)
}

/** The same, with "Today" and "Yesterday" for the last two days. */
export function whenWords(
  at: Date,
  now: Date,
  options: WhenOptions = {}
): string {
  const { withTime = false, timeZone, locale = DEFAULT_LOCALE } = options
  const dayOf = (date: Date) =>
    format(locale, { dateStyle: 'short', timeZone }).format(date)
  const day = dayOf(at)
  const word =
    day === dayOf(now)
      ? 'Today'
      : day === dayOf(new Date(now.getTime() - DAY_MS))
        ? 'Yesterday'
        : null
  if (word === null) return dateWords(at, now, options)
  if (!withTime) return word
  const time = format(locale, { timeStyle: 'short', timeZone }).format(at)
  return `${word}, ${time}`
}
