import 'server-only'

import type { Executor, Tx } from '~server/db/client'
import { databaseUrl, serverEnv, type ServerEnv } from '~server/env'

import { demoMeta } from './meta'
import { demoMode } from './mode'
import {
  lockThePeople,
  StrangersInDatabaseError,
  strangersInDatabase,
} from './strangers'

/**
 * Where the demo people may be written. They sign in with a public
 * password and public authenticator secrets, and one of them is an ops
 * admin, so they must never exist where real accounts do.
 *
 * Outside demo mode, `pnpm db:seed` adds them, and `pnpm persona:fund`
 * gives them money, only when the database is on this machine. The rule
 * reads the database's address, not NODE_ENV: a laptop in development
 * whose DATABASE_URL points at a real database is exactly the case to
 * refuse.
 *
 * In demo mode `pnpm db:seed` refuses outright: the demo's database is
 * set up by a first build, which has the demo's own checks. And
 * `pnpm persona:fund` runs only on a database that is the demo's and
 * holds nobody the demo did not make (demoDatabaseRefusal).
 */

/** The hosts that mean "a database on this machine". */
export const LOCAL_DATABASE_HOSTS = ['localhost', '127.0.0.1', '::1'] as const

/**
 * The host a connection string names, in lowercase, without the
 * brackets of an IPv6 address. A `host` parameter in the query wins, as
 * it does for the Postgres client. Null when the string cannot be read
 * or names no host.
 */
export function databaseHost(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.searchParams.get('host') ?? parsed.hostname
  const bare = host.replace(/^\[(.*)\]$/, '$1').toLowerCase()
  return bare === '' ? null : bare
}

/**
 * Whether a connection string names a database on this machine. Only
 * the three names in LOCAL_DATABASE_HOSTS count. A socket path, another
 * loopback address or a name that resolves here does not: when in
 * doubt, the database is somewhere else.
 */
export function isDatabaseOnThisMachine(url: string): boolean {
  const host = databaseHost(url)
  return (
    host !== null && (LOCAL_DATABASE_HOSTS as readonly string[]).includes(host)
  )
}

/** Why the demo people may be written here, or that they may not. */
export type DemoPeoplePlace = 'this machine' | 'demo mode' | null

/**
 * Whether the demo people may be written to the database these settings
 * name: demo mode is on, or the database is on this machine. Throws the
 * settings' own error when there is no database to name, as production
 * without DATABASE_URL.
 */
export function demoPeoplePlace(env: ServerEnv = serverEnv()): DemoPeoplePlace {
  if (demoMode(env)) return 'demo mode'
  if (isDatabaseOnThisMachine(databaseUrl(env))) return 'this machine'
  return null
}

/**
 * Why, in demo mode, a script must not write the demo people to this
 * database, or null when it may: the database is marked as the demo's
 * and holds only the people the demo makes. Call it in the transaction
 * that does the work: it locks the tables of people against writes
 * until that transaction ends, so the answer holds for the work.
 */
export async function demoDatabaseRefusal(tx: Tx): Promise<string | null> {
  await lockThePeople(tx)
  const db: Executor = tx
  if (!(await demoMeta(db))) {
    return "In demo mode this runs only on the demo's database, and this one is not marked as the demo's. Set it up with a first build: the reset route on a deployment, or pnpm demo:seed on a database on this machine."
  }
  const tables = await strangersInDatabase(db)
  if (tables.length > 0) return new StrangersInDatabaseError(tables).message
  return null
}
