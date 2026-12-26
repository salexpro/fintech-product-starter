import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'

import { ALERT_TIMINGS, type AlertTimings } from '~domain/alerts/timings'
import type { SecondApprovalFrom } from '~domain/approvals/policy'
import { DEMO_ALERT_TIMINGS } from '~domain/demo/alerts'
import { DEMO_SECOND_APPROVAL_FROM } from '~domain/demo/second-approval'
import { getAuthAdapter, type AuthAdapter } from '~server/auth'
import {
  getDb,
  getImmediateDb,
  getMockProviderDb,
  type Db,
} from '~server/db/client'
import { demoMode } from '~server/demo/mode'
import { isDatabaseConfigured, serverEnv } from '~server/env'

/** What a route needs from the outside world. */
export interface RouteRuntime {
  /** False in a production deploy that has no DATABASE_URL yet. */
  readonly databaseConfigured: boolean
  readonly db: Db
  /**
   * Where the mock providers keep their state: a small pool of their
   * own, apart from `db` (see getMockProviderDb). A test that sets `db`
   * and not this gets its `db` here too.
   */
  readonly mockProviderDb: Db
  /**
   * For a statement that commits at once while the route's transaction
   * is open (see getImmediateDb). A test that sets `db` and not this
   * gets its `db` here too.
   */
  readonly immediateDb: Db
  readonly auth: AuthAdapter
  /** The step-up kill switch. */
  readonly stepUpEnforcement: 'on' | 'off'
  /** From which amount an action needs a second person. Null is off. */
  readonly secondApprovalFrom: SecondApprovalFrom
  /** How many days a deposit cannot leave after it arrived. 0 is off. */
  readonly depositHoldDays: number
  /** How many hours nothing leaves an account after a recovery. */
  readonly recoveryHoldHours: number
  /** What a scheduler has to send to call a cron route. Unset turns them off. */
  readonly cronSecret: string | undefined
  /** After how long something is a problem, and how often it is said. */
  readonly alertTimings: AlertTimings
  /** Who is called at the end of a scheduled run (src/server/alerts/outside.ts). Unset is nobody. */
  readonly heartbeatUrl: string | undefined
  now(): Date
}

// Read on use, not on import: a route module can then be loaded without
// a database, which the build and the contract tests both rely on.
const fromEnvironment: RouteRuntime = {
  get databaseConfigured() {
    return isDatabaseConfigured()
  },
  get db() {
    return getDb()
  },
  get mockProviderDb() {
    // A runtime a test made with a database of its own, and nothing
    // said for the mocks: they use that database as well, not the one
    // in the environment
    if (this !== fromEnvironment && Object.hasOwn(this, 'db')) return this.db
    return getMockProviderDb()
  },
  get immediateDb() {
    if (this !== fromEnvironment && Object.hasOwn(this, 'db')) return this.db
    return getImmediateDb()
  },
  get auth() {
    return getAuthAdapter()
  },
  get stepUpEnforcement() {
    return serverEnv().STEP_UP_ENFORCEMENT
  },
  get secondApprovalFrom() {
    const env = serverEnv()
    return demoMode(env)
      ? DEMO_SECOND_APPROVAL_FROM
      : (env.SECOND_APPROVAL_FROM ?? null)
  },
  get depositHoldDays() {
    return serverEnv().DEPOSIT_HOLD_DAYS
  },
  get recoveryHoldHours() {
    return serverEnv().RECOVERY_HOLD_HOURS
  },
  get cronSecret() {
    return serverEnv().CRON_SECRET
  },
  get alertTimings() {
    const env = serverEnv()
    if (demoMode(env)) return DEMO_ALERT_TIMINGS
    const scheduleLateMs = env.SCHEDULE_LATE_AFTER_MINUTES * 60_000
    return { ...ALERT_TIMINGS, scheduleLateMs }
  },
  get heartbeatUrl() {
    return serverEnv().HEARTBEAT_URL
  },
  now: () => new Date(),
}

const store = globalThis as typeof globalThis & {
  __acmeRouteRuntime?: RouteRuntime
}

// A runtime for one piece of work and what it awaits, and nothing else
const scoped = new AsyncLocalStorage<RouteRuntime>()

export function getRouteRuntime(): RouteRuntime {
  return scoped.getStore() ?? store.__acmeRouteRuntime ?? fromEnvironment
}

/**
 * Runs `work` with another clock or database for the mocks, seen only
 * by `work` and what it awaits. Other requests in the same process keep
 * their own. The demo reset uses it to build its world on a clock of
 * its own, with the mock providers writing into its transaction
 * (src/server/demo/world).
 */
export function withRouteRuntime<T>(
  runtime: Partial<RouteRuntime>,
  work: () => Promise<T>
): Promise<T> {
  const base = getRouteRuntime()
  return scoped.run(
    Object.create(base, Object.getOwnPropertyDescriptors(runtime)),
    work
  )
}

/**
 * Points every route at another database, adapter or clock. For tests,
 * which call it with their own and again with `undefined` when done.
 * The app never calls it.
 */
export function setRouteRuntime(runtime: Partial<RouteRuntime> | undefined) {
  store.__acmeRouteRuntime = runtime
    ? Object.create(fromEnvironment, Object.getOwnPropertyDescriptors(runtime))
    : undefined
}
