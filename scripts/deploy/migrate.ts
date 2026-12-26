// Applies pending migrations while the production deployment is built,
// when a setting turns it on. Run it after `next build`:
//
//   pnpm build && pnpm deploy:migrate      (vercel.json does this)
//
// It runs only when all of these hold, and otherwise says why it did
// nothing and passes:
//
// - MIGRATE_ON_DEPLOY is `on`. It is off unless set.
// - VERCEL_ENV is `production`. A preview never migrates: it may share
//   the production database, and its code may never ship.
//
// It connects with DATABASE_URL_UNPOOLED, the direct connection string,
// when one is given, and with DATABASE_URL otherwise. Then it checks,
// through DATABASE_URL, that the app's database has every migration. It
// never seeds.
//
// Every migration has to work with the code before it and the code
// after it (expand, then contract), because the new schema is in place
// while the deployment before this one still serves requests, and stays
// in place if this build fails after it. See docs/deploy.md.
import { drizzle } from 'drizzle-orm/node-postgres'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'

import type { Db } from '~server/db/client'
import { migrationsFolder, runMigrations } from '~server/db/migrate'

export type Connection = 'direct' | 'pooled'

export type MigrationPlan =
  | { run: false; reason: string }
  | {
      run: true
      /** Where the migrations go. */
      url: string
      connection: Connection
      /** Where the app connects, checked once the migrations are in. */
      appUrl: string
    }

export class DeployMigrationError extends Error {
  override name = 'DeployMigrationError'
}

const POSTGRES_URL = /^postgres(ql)?:\/\//

/**
 * Whether this build applies migrations, and through which connection.
 * Throws for a setting that is wrong, so a typo fails the build instead
 * of skipping a migration quietly. Never puts a connection string in an
 * error.
 */
export function planDeployMigration(
  env: Record<string, string | undefined>
): MigrationPlan {
  const setting = env.MIGRATE_ON_DEPLOY?.trim() || 'off'
  if (setting !== 'on' && setting !== 'off') {
    throw new DeployMigrationError('MIGRATE_ON_DEPLOY must be on or off.')
  }
  if (setting === 'off') {
    return { run: false, reason: 'MIGRATE_ON_DEPLOY is not on' }
  }
  // On the platform's own build the environment is always named. When
  // it is not, something is wrong, and skipping would hide it.
  if (env.VERCEL && !env.VERCEL_ENV) {
    throw new DeployMigrationError(
      'MIGRATE_ON_DEPLOY is on and this is a Vercel build, but VERCEL_ENV is not set. Turn on access to the system environment variables in the project settings.'
    )
  }
  if (env.VERCEL_ENV !== 'production') {
    return {
      run: false,
      reason: `this is not the production deployment (VERCEL_ENV is ${
        env.VERCEL_ENV ? env.VERCEL_ENV : 'not set'
      })`,
    }
  }

  const direct = env.DATABASE_URL_UNPOOLED?.trim()
  const pooled = env.DATABASE_URL?.trim()
  const [name, url, connection] = direct
    ? (['DATABASE_URL_UNPOOLED', direct, 'direct'] as const)
    : (['DATABASE_URL', pooled, 'pooled'] as const)
  if (!url) {
    throw new DeployMigrationError(
      'MIGRATE_ON_DEPLOY is on, and neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set.'
    )
  }
  if (!POSTGRES_URL.test(url)) {
    throw new DeployMigrationError(
      `${name} must be a postgres:// connection string.`
    )
  }
  if (!pooled) {
    throw new DeployMigrationError(
      'MIGRATE_ON_DEPLOY is on and DATABASE_URL is not set, so the app would reach no database. Set it as well.'
    )
  }
  return { run: true, url, connection, appUrl: pooled }
}

/**
 * Any number that two builds agree on. Two production builds that run
 * at once take turns: the second finds nothing left to apply.
 */
export const MIGRATION_LOCK = 20_261_203

interface Journal {
  entries: { when: number; tag: string }[]
}

/** The newest migration in the repository, as drizzle-kit wrote it. */
export function newestMigration(): { when: number; tag: string } {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')
  ) as Journal
  const newest = journal.entries.at(-1)
  if (!newest) throw new DeployMigrationError('There are no migrations.')
  return newest
}

/**
 * Checks that the database the app connects to has every migration:
 * that its newest applied one is the newest in the repository. Fails
 * when DATABASE_URL_UNPOOLED and DATABASE_URL name two databases, which
 * would leave the app on a schema the migrations never reached. A plain
 * read, so it works through a pooler.
 */
export async function verifyAppDatabase(appUrl: string): Promise<void> {
  const expected = newestMigration()
  const client = new Client({
    connectionString: appUrl,
    application_name: 'acme-deploy-migrate',
  })
  await client.connect()
  let newest: string | null = null
  try {
    const { rows } = await client.query<{ created_at: string }>(
      'SELECT created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1'
    )
    newest = rows[0]?.created_at ?? null
  } catch (error) {
    // No table: nothing was ever migrated there
    if ((error as { code?: string }).code !== '42P01') throw error
  } finally {
    await client.end()
  }
  if (newest !== String(expected.when)) {
    throw new DeployMigrationError(
      `DATABASE_URL does not reach the database the migrations went to: its newest migration is not ${expected.tag}. Point DATABASE_URL and DATABASE_URL_UNPOOLED at the same database.`
    )
  }
}

/** Anything that looks like a connection string, in a message. */
const CONNECTION_STRING = /postgres(?:ql)?:\/\/\S+/gi

/**
 * A failure as one line for the build log. The ORM wraps the database's
 * error in `cause` and says only which query failed, so the cause's
 * message and code are added. A connection string is never printed.
 */
export function describeFailure(error: unknown): string {
  const scrub = (text: string) =>
    text.replace(CONNECTION_STRING, '[connection string]')
  if (!(error instanceof Error)) return scrub(String(error))
  const first = scrub(error.message.split('\n')[0].trim())
  const cause = error.cause
  if (!(cause instanceof Error)) return first
  const code = (cause as { code?: unknown }).code
  return `${first}. The database said: ${scrub(cause.message)}${
    typeof code === 'string' ? ` (${code})` : ''
  }.`
}

/**
 * Applies every pending migration on one client, next to the app that
 * still serves requests (runMigrations). On a direct connection it first
 * takes a lock for the whole run. That lock belongs to the session, which
 * a direct connection is: a pooler in transaction mode would lend the
 * session to someone else, so there is no lock through DATABASE_URL.
 */
export async function applyMigrations(url: string, connection: Connection) {
  const client = new Client({
    connectionString: url,
    application_name: 'acme-deploy-migrate',
  })
  await client.connect()
  try {
    if (connection === 'direct') {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK])
    }
    await runMigrations(drizzle(client) as unknown as Db)
  } finally {
    // Ending the session ends its lock as well
    await client.end()
  }
}

export async function runDeployMigration(
  env: Record<string, string | undefined>,
  options: {
    apply?: (url: string, connection: Connection) => Promise<void>
    verify?: (appUrl: string) => Promise<void>
    log?: (line: string) => void
  } = {}
): Promise<MigrationPlan> {
  const {
    apply = applyMigrations,
    verify = verifyAppDatabase,
    log = console.log,
  } = options
  const plan = planDeployMigration(env)
  if (!plan.run) {
    log(`deploy:migrate: nothing to do, ${plan.reason}.`)
    return plan
  }
  if (plan.connection === 'pooled') {
    log(
      'deploy:migrate: DATABASE_URL_UNPOOLED is not set, so this runs through DATABASE_URL. Set it to the direct connection string: migrations need a session of their own.'
    )
  }
  log(`deploy:migrate: applying pending migrations (${plan.connection}).`)
  await apply(plan.url, plan.connection)
  await verify(plan.appUrl)
  log('deploy:migrate: migrations are up to date.')
  return plan
}

const runDirectly =
  process.argv[1] !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])

if (runDirectly) {
  runDeployMigration(process.env).catch((error: unknown) => {
    // It names settings, never their values
    console.error(`deploy:migrate: ${describeFailure(error)}`)
    process.exitCode = 1
  })
}
