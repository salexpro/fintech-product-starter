/**
 * How long something takes, in words that promise no more than is known:
 * "within half a minute", "within 2 days". The time is what a provider
 * usually needs, and the words leave room for the checks around it.
 */

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The next whole count of a unit after `seconds`, with its name. */
function next(seconds: number, unit: number, one: string, many: string) {
  const count = (seconds - (seconds % unit)) / unit + 1
  return count === 1 ? `within ${one}` : `within ${count} ${many}`
}

export function withinWords(seconds: number): string {
  if (seconds < 0) throw new RangeError('Nothing arrives before it is sent')
  if (seconds <= 25) return 'within half a minute'
  if (seconds < HOUR) return next(seconds, MINUTE, 'a minute', 'minutes')
  if (seconds < DAY) return next(seconds, HOUR, 'an hour', 'hours')
  return next(seconds, DAY, 'a day', 'days')
}
