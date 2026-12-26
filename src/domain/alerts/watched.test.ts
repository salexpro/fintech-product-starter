import { describe, expect, it } from 'vitest'

import {
  flowReading,
  newReading,
  wellReading,
} from '~test/support/platform-reading'

import { OUTBOX_PAUSED_SWITCH } from '../outbox/events'
import { ALERT_CHECKS, type Problem } from './checks'
import { problemsIn, type PlatformReading } from './rules'
import { ALERT_TIMINGS } from './timings'
import { watchedLines } from './watched'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = new Date('2026-12-23T18:00:00Z')
const ago = (ms: number) => new Date(+NOW - ms)

const linesOf = (
  reading: PlatformReading,
  open: Problem[] = [],
  timings = ALERT_TIMINGS
) =>
  Object.fromEntries(
    watchedLines(reading, open, timings, NOW).map((line) => [line.id, line])
  )
const well = (change?: Partial<PlatformReading>) => wellReading(NOW, change)

const { waiting, flows } = well()
const stopped = (ms: number) => ({
  switchesOn: [{ key: OUTBOX_PAUSED_SWITCH, since: ago(ms) }],
  stopChangedAt: ago(ms),
})

/** Everything that can be wrong, with the line that has to say so. */
const WRONG: [line: string, change: Partial<PlatformReading>][] = [
  ['work_stopped', stopped(HOUR)],
  [
    'job_failing',
    {
      failingJobs: [
        { name: 'orders.poll', since: ago(HOUR), lastAt: ago(MINUTE) },
      ],
    },
  ],
  ['schedule_late', { scheduledRunAt: ago(HOUR) }],
  [
    'flow_quiet:share_orders',
    { flows: { ...flows, share_orders: flowReading(20, ago(2 * HOUR), NOW) } },
  ],
  ['ledger_off', { ledger: ['unreachable'] }],
  ['ledger_off', { ledgerProof: { kind: 'comparison', at: ago(50 * HOUR) } }],
  ['work_failed', { deadEvents: 1 }],
  ['work_failed', { oldestDueAt: ago(2 * HOUR) }],
  [
    'money_waiting',
    { waiting: { ...waiting, holds: { count: 1, oldestAt: ago(25 * HOUR) } } },
  ],
  ['statements_late', { statements: { problem: 'refused', lastSequence: 41 } }],
]

describe('what is watched', () => {
  it('is fine while nothing is wrong, and says what it goes by', () => {
    const lines = linesOf(well())
    expect(Object.values(lines).map(({ status }) => status)).toEqual(
      Array(12).fill('fine')
    )
    expect(lines.schedule_late.now).toBe('The last run ended 10 minutes ago.')
    expect(lines['flow_quiet:bank_deposits'].now).toBe(
      'The last one came 1 minute ago. An hour usually has 20 or more.'
    )
    expect(lines.ledger_off.now).toBe('It added up 20 hours ago.')
  })

  it.each(WRONG)(
    'is not fine before the next look tells about it: %s',
    (id, change) => {
      const reading = well(change)
      const found = problemsIn(reading, [], ALERT_TIMINGS, NOW)
      expect(found).toHaveLength(1)
      expect(linesOf(reading)[id].status).toBe('soon')
      // The others are as they were
      const others = Object.values(linesOf(reading)).filter(
        (line) => line.id !== id && line.status !== 'fine'
      )
      expect(others).toEqual([])

      expect(linesOf(reading, found)[id]).toMatchObject({
        now: 'See the alert.',
        status: 'alert',
      })
    }
  )

  it('covers every check there is', () => {
    const checks = WRONG.flatMap(([, change]) =>
      problemsIn(well(change), [], ALERT_TIMINGS, NOW).map(({ check }) => check)
    )
    expect(new Set(checks)).toEqual(new Set(ALERT_CHECKS))
  })

  it('says that work was stopped, or failed once, before anybody is told', () => {
    expect(linesOf(well(stopped(MINUTE))).work_stopped).toMatchObject({
      now: 'It was stopped, or a step of it paused, a short while ago.',
      status: 'soon',
    })
    const failingJobs = [{ name: 'orders.poll', since: NOW, lastAt: NOW }]
    expect(linesOf(well({ failingJobs })).job_failing).toMatchObject({
      now: 'One has failed a short while ago.',
      status: 'soon',
    })
  })

  it('does not call a flow fine that nothing comes through, while work is stopped', () => {
    const line = linesOf(
      well({
        ...stopped(MINUTE),
        flows: { ...flows, conversions: flowReading(20, ago(2 * HOUR), NOW) },
      })
    )['flow_quiet:conversions']
    expect(line).toMatchObject({
      now: 'The last one came 2 hours ago. Not judged while background work is stopped, nor right after.',
      status: 'cannot_tell',
    })
  })

  it('does not say that no step is late while the stop holds them all', () => {
    const reading = well({ ...stopped(5 * HOUR), oldestDueAt: ago(5 * HOUR) })
    expect(linesOf(reading).work_failed).toMatchObject({
      now: 'They are late. Not judged while background work is stopped, nor right after.',
      status: 'cannot_tell',
    })
  })

  it('claims nothing on the first day', () => {
    const lines = linesOf(newReading(NOW))
    const unknown = Object.values(lines).filter(
      ({ status }) => status === 'cannot_tell'
    )
    expect(unknown.map(({ id }) => id)).toEqual([
      'schedule_late',
      'flow_quiet:bank_deposits',
      'flow_quiet:bank_withdrawals',
      'flow_quiet:chain_sends',
      'flow_quiet:share_orders',
      'flow_quiet:conversions',
      'ledger_off',
      'statements_late',
    ])
    expect(lines['flow_quiet:conversions'].now).toBe(
      'None has come in the last 5 weeks. They do not come often or regularly enough to tell when they stop.'
    )
  })

  it('says of a ledger in TigerBeetle when it was compared, not that it added up', () => {
    const at = ago(3 * MINUTE)
    const reading = well({ ledgerProof: { kind: 'comparison', at } })
    expect(linesOf(reading).ledger_off).toMatchObject({
      now: 'Its two databases were compared 3 minutes ago.',
      status: 'fine',
    })
  })

  it('gives each limit whole', () => {
    const timings = { ...ALERT_TIMINGS, scheduleLateMs: 90 * MINUTE }
    expect(linesOf(well(), [], timings).schedule_late.toldWhen).toBe(
      'No scheduled run has ended for 90 minutes'
    )
  })
})
