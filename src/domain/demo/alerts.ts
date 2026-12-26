import { ALERT_TIMINGS, type AlertTimings } from '../alerts/timings'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/**
 * The timings of the demo, where nobody waits for half an hour. A visitor
 * who turns on the emergency stop sees who is told after a minute. The
 * demo turns it off after ten (DEMO_SWITCH_LIFETIME_MS).
 *
 * Its schedule is the platform's own, once a day, so only a day and a half
 * without a run is late there.
 */
export const DEMO_ALERT_TIMINGS: AlertTimings = {
  ...ALERT_TIMINGS,
  everyMs: 20 * SECOND,
  switchOnMs: MINUTE,
  scheduleLateMs: 36 * HOUR,
  clearMs: MINUTE,
  remindMs: {
    ...ALERT_TIMINGS.remindMs,
    now: { first: 3 * MINUTE, longest: 4 * HOUR },
  },
}
