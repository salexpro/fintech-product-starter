import { execFileSync } from 'node:child_process'
import { Client } from 'pg'

import { appEnv, databaseUrl } from './settings'

/**
 * The database of the app under test, and the template each spec file
 * starts from.
 *
 * The global setup builds the template once per run, the way a local
 * database is built: `pnpm db:migrate`, then `pnpm db:seed`, which adds
 * the reference data and the five personas with no balances. Before the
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
 * Runs a database script as a developer would, outside production: that
 * is where `pnpm db:seed` adds the personas. What it prints stays here,
 * since the seed prints the personas' password, and a failure shows
 * the error alone.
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
  await resetDatabase()
}

/**
 * Puts the app's database back to the template. The app keeps running:
 * its pools lose their connections and open new ones on the next query.
 */
export async function resetDatabase() {
  await withAdmin(async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`)
  })
}
