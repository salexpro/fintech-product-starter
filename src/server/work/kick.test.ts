import { DrizzleQueryError } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EnvError } from '~lib/env'
import type { Db } from '~server/db/client'
import { setRouteRuntime } from '~server/http/runtime'

import {
  KICK_BUDGET_MS,
  KICK_STALE_MARGIN_MS,
  kickBackgroundWork,
} from './kick'
import type { BackgroundWorkResult, runBackgroundWork } from './run'

// No database here. The run itself is tested in work.integration.test.ts.

const db = { name: 'the pool' } as unknown as Db

const nothingDone: BackgroundWorkResult = {
  stopped: false,
  outOfTime: false,
  alerts: { status: 'done', opened: 0, closed: 0, sent: 0 },
  outbox: {
    claimed: 0,
    done: 0,
    retried: 0,
    dead: 0,
    released: 0,
    lost: 0,
    reclaimed: 0,
    stopped: false,
    outOfTime: false,
  },
  sweepers: [],
  handled: 0,
  stuck: 0,
  failed: 0,
}

const withDatabase = () => setRouteRuntime({ databaseConfigured: true, db })

/** Collects what was scheduled, so a test decides when it runs. */
function collector() {
  const tasks: (() => Promise<void>)[] = []
  return {
    tasks,
    schedule: (task: () => Promise<void>) => void tasks.push(task),
  }
}

afterEach(() => {
  setRouteRuntime(undefined)
  vi.restoreAllMocks()
})

describe('kickBackgroundWork', () => {
  it('schedules one short run and returns at once', async () => {
    withDatabase()
    const { tasks, schedule } = collector()
    const run = vi.fn<typeof runBackgroundWork>(async () => nothingDone)

    expect(kickBackgroundWork({ schedule, run })).toBe(true)

    expect(tasks).toHaveLength(1)
    expect(run).not.toHaveBeenCalled()

    await tasks[0]()
    expect(run).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledWith(db, {
      budgetMs: KICK_BUDGET_MS,
      workerId: expect.stringMatching(/^kick:[0-9a-f-]{36}$/),
    })
  })

  it('keeps its budget small, and takes another', async () => {
    expect(KICK_BUDGET_MS).toBeGreaterThanOrEqual(2_000)
    expect(KICK_BUDGET_MS).toBeLessThanOrEqual(3_000)

    withDatabase()
    const { tasks, schedule } = collector()
    const run = vi.fn<typeof runBackgroundWork>(async () => nothingDone)
    kickBackgroundWork({ schedule, run, budgetMs: 500 })
    await tasks[0]()
    expect(run.mock.calls[0][1].budgetMs).toBe(500)
  })

  it('gives every run a worker id of its own', async () => {
    withDatabase()
    const { tasks, schedule } = collector()
    const run = vi.fn<typeof runBackgroundWork>(async () => nothingDone)
    kickBackgroundWork({ schedule, run })
    kickBackgroundWork({ schedule, run })
    await Promise.all(tasks.map((task) => task()))
    const [first, second] = run.mock.calls.map((call) => call[1].workerId)
    expect(first).not.toBe(second)
  })

  it('does nothing outside a request, and does not throw', () => {
    withDatabase()
    const run = vi.fn<typeof runBackgroundWork>(async () => nothingDone)
    // The real `after` of Next.js: it throws without a request around it
    expect(kickBackgroundWork({ run })).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('does nothing on a deployment without a database', () => {
    setRouteRuntime({
      databaseConfigured: false,
      get db(): never {
        throw new EnvError('DATABASE_URL is not set')
      },
    })
    const { tasks, schedule } = collector()
    expect(kickBackgroundWork({ schedule })).toBe(false)
    expect(tasks).toHaveLength(0)
  })

  it('does nothing when the settings cannot even be read', () => {
    setRouteRuntime({
      get databaseConfigured(): never {
        throw new EnvError('Invalid server environment')
      },
    })
    const { tasks, schedule } = collector()
    expect(kickBackgroundWork({ schedule })).toBe(false)
    expect(tasks).toHaveLength(0)
  })

  it('logs a run that fails and lets nothing escape', async () => {
    withDatabase()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, schedule } = collector()
    const run = vi.fn<typeof runBackgroundWork>(async () => {
      throw new Error('connection terminated')
    })

    kickBackgroundWork({ schedule, run })
    await expect(tasks[0]()).resolves.toBeUndefined()

    expect(error).toHaveBeenCalledOnce()
    expect(JSON.parse(String(error.mock.calls[0][0]))).toMatchObject({
      event: 'work.kick.failed',
      workerId: expect.stringMatching(/^kick:/),
      error: 'Error: connection terminated',
    })
  })

  it('logs a failed query by its cause, never its parameters', async () => {
    withDatabase()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, schedule } = collector()
    const secret = 'acct-4111-1111-1111'
    const run = vi.fn<typeof runBackgroundWork>(async () => {
      throw new DrizzleQueryError(
        'select * from switches where key = $1',
        [secret],
        Object.assign(new Error('timeout exceeded when trying to connect'), {})
      )
    })

    kickBackgroundWork({ schedule, run })
    await tasks[0]()

    const logged = String(error.mock.calls[0][0])
    expect(JSON.parse(logged)).toMatchObject({
      event: 'work.kick.failed',
      error:
        'Error: timeout exceeded when trying to connect; via Error: Failed query: select * from switches where key = $1',
    })
    expect(logged).not.toContain(secret)
  })
})

describe('kicks that overlap in one process', () => {
  /** Lets the scheduled tasks get as far as they can. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  /** A run that waits until the test lets it end, and counts overlaps. */
  function heldRun() {
    const ends: (() => void)[] = []
    const state = { inFlight: 0, most: 0 }
    const run = vi.fn<typeof runBackgroundWork>(async () => {
      state.inFlight += 1
      state.most = Math.max(state.most, state.inFlight)
      await new Promise<void>((resolve) => ends.push(resolve))
      state.inFlight -= 1
      return nothingDone
    })
    return { run, state, end: (index: number) => ends[index]() }
  }

  it('run one at a time, and the kicks that came meanwhile make one more run', async () => {
    withDatabase()
    const { tasks, schedule } = collector()
    const { run, state, end } = heldRun()

    for (let kick = 0; kick < 5; kick += 1) {
      expect(kickBackgroundWork({ schedule, run })).toBe(true)
    }
    const all = Promise.all(tasks.map((task) => task()))
    await settle()
    expect(run).toHaveBeenCalledTimes(1)

    end(0)
    await settle()
    // The four that waited, folded into one
    expect(run).toHaveBeenCalledTimes(2)

    end(1)
    await all
    expect(run).toHaveBeenCalledTimes(2)
    expect(state.most).toBe(1)
  })

  it('drop a kick that comes in during the follow-up, for the tick', async () => {
    withDatabase()
    const { tasks, schedule } = collector()
    const { run, state, end } = heldRun()

    kickBackgroundWork({ schedule, run })
    kickBackgroundWork({ schedule, run })
    const first = Promise.all(tasks.map((task) => task()))
    await settle()
    end(0)
    await settle()
    expect(run).toHaveBeenCalledTimes(2)

    // During the follow-up
    kickBackgroundWork({ schedule, run })
    const late = tasks[2]()
    await settle()
    end(1)
    await Promise.all([first, late])

    expect(run).toHaveBeenCalledTimes(2)
    expect(state.most).toBe(1)
  })

  it('run again for a kick that comes after the run ended', async () => {
    withDatabase()
    const { tasks, schedule } = collector()
    const run = vi.fn<typeof runBackgroundWork>(async () => nothingDone)

    kickBackgroundWork({ schedule, run })
    await tasks[0]()
    kickBackgroundWork({ schedule, run })
    await tasks[1]()

    expect(run).toHaveBeenCalledTimes(2)
  })

  it('let the next kick run after a run that failed', async () => {
    withDatabase()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, schedule } = collector()
    const run = vi
      .fn<typeof runBackgroundWork>()
      .mockRejectedValueOnce(new Error('connection terminated'))
      .mockResolvedValue(nothingDone)

    kickBackgroundWork({ schedule, run })
    await tasks[0]()
    kickBackgroundWork({ schedule, run })
    await tasks[1]()

    expect(run).toHaveBeenCalledTimes(2)
  })
})

describe('a kick whose run never ends', () => {
  afterEach(() => vi.useRealTimers())

  it('holds back the kicks after it only until its time is well past, then lets one run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = new Date('2026-03-01T10:00:00.000Z')
    vi.setSystemTime(start)
    withDatabase()
    const { tasks, schedule } = collector()

    // A run that hangs: a handler stuck on a call that never answers
    const hung = vi.fn<typeof runBackgroundWork>(() => new Promise(() => {}))
    kickBackgroundWork({ schedule, run: hung })
    void tasks[0]()
    await Promise.resolve()
    expect(hung).toHaveBeenCalledOnce()

    // While it could still be working, another kick waits for it
    const later = vi.fn<typeof runBackgroundWork>(async () => nothingDone)
    vi.setSystemTime(start.getTime() + KICK_BUDGET_MS)
    kickBackgroundWork({ schedule, run: later })
    await tasks[1]()
    expect(later).not.toHaveBeenCalled()

    // Past its budget and the margin, it is taken for dead
    vi.setSystemTime(
      start.getTime() + KICK_BUDGET_MS + KICK_STALE_MARGIN_MS + 1
    )
    kickBackgroundWork({ schedule, run: later })
    await tasks[2]()
    expect(later).toHaveBeenCalledOnce()

    // And kicks work as before from then on
    kickBackgroundWork({ schedule, run: later })
    await tasks[3]()
    expect(later).toHaveBeenCalledTimes(2)
  })
})
