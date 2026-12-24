const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const some = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? '' : 's'}`

/**
 * A length of time in words, in its largest whole unit: "3 hours". Hours go
 * on until two days, since "1 day" would hide most of a second one.
 */
export function durationInWords(ms: number): string {
  if (Number.isNaN(ms) || ms < MINUTE) return 'less than a minute'
  if (ms < HOUR) return some(Math.floor(ms / MINUTE), 'minute')
  if (ms < 2 * DAY) return some(Math.floor(ms / HOUR), 'hour')
  return some(Math.floor(ms / DAY), 'day')
}

/**
 * A limit in words, in the largest unit that has all of it: "90 minutes",
 * and not "1 hour".
 */
export function limitInWords(ms: number): string {
  if (!Number.isFinite(ms)) throw new RangeError('A limit is a length of time')
  if (ms >= 2 * DAY && ms % DAY === 0) return some(ms / DAY, 'day')
  if (ms >= HOUR && ms % HOUR === 0) return some(ms / HOUR, 'hour')
  return some(Math.ceil(ms / MINUTE), 'minute')
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const two = (value: number) => String(value).padStart(2, '0')

/**
 * A moment for a text that leaves the app, where nobody's own time zone
 * is known: "23 Dec, 09:05 UTC".
 */
export function utcTimeInWords(at: Date): string {
  const day = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`
  return `${day}, ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`
}
