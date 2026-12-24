import { describe, expect, it } from 'vitest'

import { DEMO_ALERT_TIMINGS } from './alerts'
import { DEMO_SWITCH_LIFETIME_MS } from './limits'

const HOUR = 60 * 60_000

describe('the timings of the demo', () => {
  it('tell about the stop, and that it is over, while a visitor is still there', () => {
    const { everyMs, switchOnMs, clearMs, remindMs } = DEMO_ALERT_TIMINGS
    // Found a look after its time, and well before the demo turns it off
    expect(switchOnMs + everyMs).toBeLessThan(2 * 60_000)
    expect(switchOnMs + remindMs.now.first + everyMs).toBeLessThan(
      DEMO_SWITCH_LIFETIME_MS
    )
    expect(clearMs + 2 * everyMs).toBeLessThan(2 * 60_000)
  })

  it('give the platform its one run a day, which can come an hour late', () => {
    expect(DEMO_ALERT_TIMINGS.scheduleLateMs).toBeGreaterThan(25 * HOUR)
  })
})
