/** The date in New York, where the day of a trade in US shares is counted. */
const tradeDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
})

/**
 * When a trade in US shares settles if nobody said another day: the next
 * weekday. At 14:00 UTC, which is the morning in New York and the same date
 * from Honolulu to Tokyo.
 *
 * It knows no holidays, so it can say a day on which no US broker pays. A
 * broker gives the day with each fill, and that one counts. This is what the
 * mock broker says, and what holds for a fill that has no day.
 */
export function usualSettlement(executedAt: Date): Date {
  const day = new Date(`${tradeDate.format(executedAt)}T14:00:00.000Z`)
  do day.setUTCDate(day.getUTCDate() + 1)
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6)
  return day
}

/** No weekend makes it longer than this, in days. */
export const LONGEST_USUAL_SETTLEMENT = 4
