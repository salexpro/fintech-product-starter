import { describe, expect, it } from 'vitest'

import {
  flowReading,
  newReading,
  wellReading,
} from '~test/support/platform-reading'

import { handlerPausedSwitch, OUTBOX_PAUSED_SWITCH } from '../outbox/events'
import type { ImportProblem } from '../reconciliation/statement'
import {
  DECISION_QUEUES,
  FLOWS,
  LEDGER_PROOFS,
  type Flow,
  type Problem,
  type WaitingQueue,
} from './checks'
import { problemsIn, type PlatformReading } from './rules'
import { ALERT_TIMINGS } from './timings'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = new Date('2026-12-23T18:00:00Z')
const ago = (ms: number) => new Date(+NOW - ms)

const well = (change?: Partial<PlatformReading>) => wellReading(NOW, change)

const problems = (
  change: Partial<PlatformReading>,
  open: readonly Problem[] = [],
  now = NOW
) => problemsIn(well(change), open, ALERT_TIMINGS, now)

describe('a platform that is well', () => {
  it('has no problem', () => {
    expect(problems({})).toEqual([])
  })

  it('has none on its first day, with no history and no run yet', () => {
    expect(problems(newReading(NOW))).toEqual([])
  })
})

describe('work that was stopped', () => {
  it('is told once the stop has been on for half an hour', () => {
    const on = (ms: number) => ({
      switchesOn: [{ key: OUTBOX_PAUSED_SWITCH, since: ago(ms) }],
    })
    expect(problems(on(30 * MINUTE - 1))).toEqual([])
    expect(problems(on(30 * MINUTE))).toEqual([
      {
        check: 'work_stopped',
        subject: OUTBOX_PAUSED_SWITCH,
        since: ago(30 * MINUTE),
        facts: {},
      },
    ])
  })

  it('is one problem for each switch', () => {
    const paused = handlerPausedSwitch('transfer.cleared')
    const found = problems({
      switchesOn: [
        { key: OUTBOX_PAUSED_SWITCH, since: ago(HOUR) },
        { key: paused, since: ago(2 * HOUR) },
      ],
    })
    expect(found.map(({ subject }) => subject)).toEqual([
      OUTBOX_PAUSED_SWITCH,
      paused,
    ])
  })

  it('is not over because somebody turned the stop off and on again', () => {
    const [told] = problems({
      switchesOn: [{ key: OUTBOX_PAUSED_SWITCH, since: ago(HOUR) }],
    })
    const again = {
      switchesOn: [{ key: OUTBOX_PAUSED_SWITCH, since: ago(MINUTE) }],
    }
    expect(problems(again)).toEqual([])
    expect(problems(again, [told])).toEqual([{ ...told, since: ago(MINUTE) }])
    expect(problems({}, [told])).toEqual([])
  })
})

describe('a job that fails', () => {
  const fails = (since: number, last: number) => ({
    failingJobs: [
      { name: 'transfers.status_checks', since: ago(since), lastAt: ago(last) },
    ],
  })

  it('is told once it has failed for half an hour, with no good run between', () => {
    expect(problems(fails(40 * MINUTE, 11 * MINUTE))).toEqual([])
    expect(problems(fails(40 * MINUTE, 10 * MINUTE))).toEqual([
      {
        check: 'job_failing',
        subject: 'transfers.status_checks',
        since: ago(40 * MINUTE),
        facts: {},
      },
    ])
  })

  it('is not told for one failure, however long ago it was', () => {
    expect(problems(fails(8 * HOUR, 8 * HOUR))).toEqual([])
  })

  it('goes on while it fails now and then, and says since when it does now', () => {
    const [told] = problems(fails(2 * HOUR, MINUTE))
    expect(problems(fails(5 * MINUTE, MINUTE), [told])).toEqual([
      { ...told, since: ago(5 * MINUTE) },
    ])
    expect(problems({}, [told])).toEqual([])
  })
})

describe('work that nothing gets to', () => {
  const told = {
    check: 'work_behind',
    subject: 'events',
    since: null,
    facts: { limitMs: HOUR },
  }
  /** As of the last look, five minutes ago: a run began then. */
  const LOOK = 5 * MINUTE
  const due = (at: Date) => ({ oldestDueAt: at })

  it('is told once a run has passed by a step that was due for an hour', () => {
    expect(problems(due(ago(LOOK + HOUR - 1)))).toEqual([])
    expect(problems(due(ago(LOOK + HOUR)))).toEqual([told])
  })

  it('is not told of what became due while nothing ran at all', () => {
    // The last run left a step for the next one, which comes in the morning
    const night = { lastLookAt: ago(9 * HOUR), ...due(ago(9 * HOUR - 1)) }
    expect(problems(night)).toEqual([])
    expect(problems({ ...night, lastLookAt: null })).toEqual([])
  })

  it('has an hour from the moment a stop or a pause is over', () => {
    const after = (ms: number) => ({
      ...due(ago(9 * HOUR)),
      switchChangedAt: ago(LOOK + ms),
    })
    expect(problems(after(HOUR - 1))).toEqual([])
    expect(problems(after(HOUR))).toEqual([told])
  })

  const stopped = (ms: number) => ({
    ...due(ago(9 * HOUR)),
    switchesOn: [{ key: OUTBOX_PAUSED_SWITCH, since: ago(ms) }],
    switchChangedAt: ago(ms),
  })

  it('is one problem with the stop while that is on', () => {
    const found = problems(stopped(9 * HOUR))
    expect(found.map(({ check }) => check)).toEqual(['work_stopped'])
  })

  it('is not over because somebody changed a switch', () => {
    const [known] = problems(due(ago(9 * HOUR)))
    expect(problems(stopped(MINUTE), [known])).toEqual([known])
    const after = { ...due(ago(9 * HOUR)), switchChangedAt: ago(MINUTE) }
    expect(problems(after, [known])).toEqual([known])
    expect(problems(due(ago(MINUTE)), [known])).toEqual([])
  })
})

describe('a schedule that does not come', () => {
  it('is late after three ticks without a run that ended', () => {
    expect(problems({ scheduledRunAt: ago(45 * MINUTE - 1) })).toEqual([])
    expect(problems({ scheduledRunAt: ago(45 * MINUTE) })).toMatchObject([
      { check: 'schedule_late', facts: { neverRan: false } },
    ])
  })

  it('is late when it never came at all', () => {
    const found = problems({
      scheduledRunAt: null,
      watchingSince: ago(45 * MINUTE),
    })
    expect(found).toMatchObject([
      {
        check: 'schedule_late',
        since: ago(45 * MINUTE),
        facts: { neverRan: true },
      },
    ])
  })
})

describe('a flow that has gone quiet', () => {
  const lastAt = ago(100 * MINUTE)
  const quiet = (flow: Flow = 'bank_withdrawals') => ({
    flows: { ...well().flows, [flow]: flowReading(20, lastAt, NOW) },
  })

  it('is found although nothing failed and nothing is stuck', () => {
    expect(problems(quiet())).toEqual([
      {
        check: 'flow_quiet',
        subject: 'bank_withdrawals',
        since: lastAt,
        facts: { hours: 1, before: [20, 20, 20, 20] },
      },
    ])
  })

  it('is judged by itself: one can stop while the others move', () => {
    for (const flow of FLOWS) {
      expect(problems(quiet(flow)).map(({ subject }) => subject)).toEqual([
        flow,
      ])
    }
  })

  it('is not told next to the emergency stop, nor until a window after it', () => {
    const stopped = {
      ...quiet(),
      switchesOn: [{ key: OUTBOX_PAUSED_SWITCH, since: ago(3 * HOUR) }],
      stopChangedAt: ago(3 * HOUR),
    }
    expect(problems(stopped).map(({ check }) => check)).toEqual([
      'work_stopped',
    ])
    const since = (ms: number) => ({ ...quiet(), stopChangedAt: ago(ms) })
    expect(problems(since(89 * MINUTE))).toEqual([])
    expect(problems(since(90 * MINUTE))).toHaveLength(1)
  })

  it('has as long after a stop as it has to be quiet, also when it comes in batches', () => {
    const daily = flowReading(0, ago(25 * HOUR), NOW)
    const every = [40, 40, 40, 40]
    const batch = {
      ...daily,
      windows: daily.windows.map((window) =>
        window.hours === 3
          ? {
              ...window,
              before: every,
              steps: [1, 1, 1, 1],
              days: { due: 20, missed: 0 },
            }
          : window
      ),
    }
    const since = (ms: number) => ({
      flows: { ...well().flows, bank_deposits: batch },
      stopChangedAt: ago(ms),
    })
    expect(problems(since(7 * HOUR - 1))).toEqual([])
    expect(problems(since(7 * HOUR))).toMatchObject([
      { subject: 'bank_deposits', facts: { hours: 3, before: every } },
    ])
  })

  it('is not found while the app was away, which is why nothing came', () => {
    // It asks the providers after it has looked, so it does not know yet
    const until = ago(95 * MINUTE)
    const away = {
      flows: {
        ...well().flows,
        bank_withdrawals: flowReading(20, lastAt, until),
      },
    }
    expect(problems(away)).toEqual([])
  })

  it('stays found at night, when nothing is usual, until something newer comes', () => {
    const known: Problem = {
      check: 'flow_quiet',
      subject: 'bank_withdrawals',
      since: lastAt,
      facts: { hours: 1, before: [20, 21, 19, 20] },
    }
    const night = (last: Date) => ({
      flows: {
        ...well().flows,
        bank_withdrawals: flowReading(0, last, NOW),
      },
    })
    expect(problems(night(lastAt), [known])).toEqual([known])
    // Also one that was on its way while the app looked, and is dated before
    expect(problems(night(ago(HOUR + 1)), [known])).toEqual([])
    expect(problems(night(ago(MINUTE)), [known])).toEqual([])
    const unknown = { ...known, since: null }
    expect(problems(night(lastAt), [unknown])).toEqual([])
    // An alert of another flow says nothing about this one
    expect(
      problems(night(lastAt), [{ ...known, subject: 'conversions' }])
    ).toEqual([])
  })
})

describe('money that waits', () => {
  const waits = (queue: WaitingQueue, oldestAt: Date | null, count = 2) => ({
    waiting: { ...well().waiting, [queue]: { count, oldestAt } },
  })

  it('is told an hour after a flow gave up on a transfer', () => {
    expect(problems(waits('transfers', ago(HOUR - 1)))).toEqual([])
    expect(problems(waits('transfers', ago(HOUR)))).toEqual([
      {
        check: 'money_waiting',
        subject: 'transfers',
        since: null,
        facts: {},
        size: 2,
      },
    ])
  })

  it('goes on until no transfer is parked, not until the old ones are gone', () => {
    const [told] = problems(waits('transfers', ago(HOUR)))
    const known = [told]
    expect(problems(waits('transfers', ago(MINUTE)), known)).toEqual([told])
    expect(problems(waits('transfers', null, 0), known)).toEqual([])
  })

  it.each(DECISION_QUEUES)('gives a person a day for %s', (queue) => {
    const late = waits(queue, ago(24 * HOUR))
    const told: Problem = {
      check: 'money_waiting',
      subject: queue,
      since: null,
      facts: { limitMs: 24 * HOUR },
    }
    const inTime = waits(queue, ago(24 * HOUR - 1))
    expect(problems(inTime)).toEqual([])
    expect(problems(late)).toEqual([told])
    // Some always wait there, so it is over once none waits for long
    expect(problems(inTime, [told])).toEqual([])
  })

  it.each(['orders', 'conversions'] as const)(
    'tells about %s at once: they are past their own time when counted',
    (queue) => {
      expect(problems(waits(queue, null, 1))).toEqual([
        {
          check: 'money_waiting',
          subject: queue,
          since: null,
          facts: {},
          size: 1,
        },
      ])
    }
  )
})

describe('a proof of the ledger that does not come to its end', () => {
  it.each(LEDGER_PROOFS)('is told after two days: %s', (kind) => {
    const last = ago(48 * HOUR)
    const told = {
      check: 'ledger_unproven',
      subject: 'ledger',
      since: last,
      facts: { proof: kind },
    }
    const proven = (at: Date | null) => ({ ledgerProof: { kind, at } })
    expect(problems(proven(ago(48 * HOUR - 1)))).toEqual([])
    expect(problems(proven(last))).toEqual([told])
    // Also when the first one never comes
    expect(problems({ ...proven(null), watchingSince: last })).toEqual([told])
  })
})

describe('statements that do not come in', () => {
  const late = (
    problem: ImportProblem | null,
    lastSequence: number | null = 41
  ) => ({ statements: { problem, lastSequence } })
  const told = (subject: ImportProblem, lastSequence: number | null = 41) => ({
    check: 'statements_late',
    subject,
    since: null,
    facts: { lastSequence },
  })

  it('are told until one has come in, whatever hides why', () => {
    const refused = problems(late('refused'))
    expect(refused).toEqual([told('refused')])
    // The bank does not answer the next time, so its refusal is forgotten
    expect(problems(late(null), refused)).toEqual([told('refused')])
    expect(problems(late(null, 42), refused)).toEqual([])
  })

  it('are told anew when the trouble is another one', () => {
    const known = problems(late('no_statement'))
    expect(problems(late('refused'), known)).toEqual([
      told('refused'),
      told('no_statement'),
    ])
  })

  it('are told of a bank that never sent one', () => {
    const known = problems(late('no_statement', null))
    expect(problems(late(null, null), known)).toEqual([
      told('no_statement', null),
    ])
    expect(problems(late(null, 1), known)).toEqual([])
  })
})

describe('the rest', () => {
  it('is told as it is read', () => {
    // One that hides behind another would never be told
    const ledger = ['stores_differ', 'unreachable'] as const
    const found = problems({ deadEvents: 3, ledger })
    expect(found).toEqual([
      { check: 'ledger_off', subject: 'stores_differ', since: null, facts: {} },
      { check: 'ledger_off', subject: 'unreachable', since: null, facts: {} },
      {
        check: 'work_failed',
        subject: 'events',
        since: null,
        facts: {},
        size: 3,
      },
    ])
  })
})
