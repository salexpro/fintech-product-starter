import { execFileSync } from 'node:child_process'
import { Client } from 'pg'

import { PERSONAS } from '~domain/demo/personas'
import { createDb, createPool } from '~server/db/client'
import { chooseLedgerStore } from '~server/ledger/choice'

import { appEnv, databaseUrl, onTigerBeetle } from './settings'

/**
 * The database of the app under test, and the template each spec file
 * starts from.
 *
 * The global setup builds the template once per run, the way a local
 * database is built: `pnpm db:migrate`, then `pnpm db:seed`, which adds
 * the reference data and the seven personas with no balances: it adds
 * the personas only to a database on this machine (localhost, 127.0.0.1
 * or ::1, src/server/demo/where-people-go.ts), and the setup checks
 * that they are there. Before the
 * first test of each spec file, the app's database is dropped and made
 * again as a copy of the template (resetDatabase). Postgres copies a
 * database file by file, so a reset takes a fraction of a second, where
 * migrating and seeding again would take several.
 */

function urlFor(database: string): string {
  const url = new URL(databaseUrl)
  url.pathname = `/${database}`
  return url.toString()
}

const name = decodeURIComponent(new URL(databaseUrl).pathname.slice(1))
const template = `${name}_template`

// A reset drops the database. Only one whose name says it is for these
// tests may be dropped, so a mistyped URL cannot empty another.
if (!/^[a-z0-9_]+_e2e$/.test(name)) {
  throw new Error(
    `E2E_DATABASE_URL names the database "${name}". The end-to-end tests drop and copy their database, so its name has to end in _e2e.`
  )
}

async function withAdmin(work: (client: Client) => Promise<void>) {
  const client = new Client({ connectionString: urlFor('postgres') })
  await client.connect()
  try {
    await work(client)
  } finally {
    await client.end()
  }
}

/**
 * Runs a database script as a developer would, with demo mode off. What
 * it prints stays here, since the seed prints the personas' password,
 * and a failure shows the error alone.
 */
function run(script: string, database: string) {
  try {
    execFileSync('pnpm', ['--silent', script], {
      env: {
        ...process.env,
        ...appEnv,
        NODE_ENV: 'development',
        DATABASE_URL: urlFor(database),
      },
      stdio: 'pipe',
    })
  } catch (error) {
    const { stderr = '' } = error as { stderr?: Buffer }
    throw new Error(`pnpm ${script} failed:\n${stderr}`, { cause: error })
  }
}

/**
 * Builds the template, a migrated and seeded database, and gives the
 * app a copy of it.
 */
export async function prepareDatabase() {
  await withAdmin(async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`)
    await admin.query(`CREATE DATABASE "${template}"`)
  })
  run('db:migrate', template)
  run('db:seed', template)
  await assertPersonasIn(template)
  await resetDatabase()
}

/**
 * Stops the run with a plain sentence when the seed left the personas
 * out, as it does for a database that is not on this machine: every
 * journey signs in as one of them.
 */
async function assertPersonasIn(database: string) {
  const client = new Client({ connectionString: urlFor(database) })
  await client.connect()
  try {
    const { rows } = await client.query<{ n: number }>(
      'select count(*)::int as n from auth_user where id = any($1)',
      [PERSONAS.map((persona) => persona.id)]
    )
    if (rows[0].n !== PERSONAS.length) {
      throw new Error(
        `pnpm db:seed left the demo personas out of the end-to-end database. It adds them only to a database on this machine, so E2E_DATABASE_URL has to name localhost, 127.0.0.1 or ::1.`
      )
    }
  } finally {
    await client.end()
  }
}

/**
 * Puts the app's database back to the template. The app keeps running:
 * its pools lose their connections and open new ones on the next query.
 *
 * Nothing in TigerBeetle can be put back. The new database gets a namespace
 * of its own there instead, in which nobody has anything yet. The app does
 * that when it starts, and it does not start again here.
 */
export async function resetDatabase() {
  await withAdmin(async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`)
  })
  if (!onTigerBeetle) return
  const pool = createPool(databaseUrl, { max: 1 })
  try {
    await chooseLedgerStore(createDb(pool), 'tigerbeetle')
  } finally {
    await pool.end()
  }
}

async function query(...statements: string[]) {
  const client = new Client({ connectionString: urlFor(name) })
  await client.connect()
  try {
    for (const statement of statements) await client.query(statement)
  } finally {
    await client.end()
  }
}

/**
 * The newest mail the app sent to an address, from what the mock of the mail
 * service keeps. Null while there is none.
 */
export async function mailTo(
  address: string
): Promise<{ subject: string; text: string } | null> {
  const client = new Client({ connectionString: urlFor(name) })
  await client.connect()
  try {
    const { rows } = await client.query(
      `select data from mock_provider_records
        where kind = 'email' and data ->> 'to' = $1
        order by created_at desc limit 1`,
      [address]
    )
    return rows[0]?.data ?? null
  } finally {
    await client.end()
  }
}

/** Ends the hold of every recovery, as the day after would. */
export const endRecoveryHolds = () =>
  query(
    "update account_recoveries set at = at - interval '2 days', holds_until = holds_until - interval '2 days'"
  )

/** Ends the cool-off of every address, as the day after would. */
export const endCoolOffs = () =>
  query('update withdrawal_destinations set usable_after = created_at')

/** Ends the days in which a deposit cannot leave, as the week after would. */
export const endDepositHolds = () =>
  query(
    "update transfers set settled_at = settled_at - interval '7 days' where kind = 'deposit'"
  )

/**
 * Lets time pass for the switches and the alerts: each of their times is
 * moved back by so many minutes, as it would be that much later.
 */
export function minutesPass(minutes: number) {
  const back = (column: string) =>
    `${column} = ${column} - interval '${minutes} minutes'`
  return query(
    `update system_switches set ${back('updated_at')}`,
    `update alerts set ${['opened_at', 'clear_since', 'taken_at', 'remind_at'].map(back).join(', ')} where closed_at is null`,
    `update alert_watch set ${['checked_at', 'next_check_at', 'scheduled_run_at'].map(back).join(', ')}`
  )
}
