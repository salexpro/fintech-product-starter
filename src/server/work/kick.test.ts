import { afterEach, describe, expect, it, vi } from 'vitest'

import { EnvError } from '~lib/env'
import type { Db } from '~server/db/client'
import { setRouteRuntime } from '~server/http/runtime'

import { KICK_BUDGET_MS, kickBackgroundWork } from './kick'
import type { BackgroundWorkResult, runBackgroundWork } from './run'

// No database here. The run itself is tested in work.integration.test.ts.

const db = { name: 'the pool' } as unknown as Db

const nothingDone: BackgroundWorkResult = {
  stopped: false,
  outOfTime: false,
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
      error: 'connection terminated',
    })
  })
})
