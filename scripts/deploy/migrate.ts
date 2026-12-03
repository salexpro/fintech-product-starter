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
// when one is given, and with DATABASE_URL otherwise. It never seeds.
//
// Every migration has to work with the code before it and the code
// after it (expand, then contract), because the new schema is in place
// while the deployment before this one still serves requests, and stays
// in place if this build fails after it. See docs/deploy.md.
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { drizzle } from 'drizzle-orm/node-postgres'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'

import { migrationsFolder } from '~server/db/migrate'

export type Connection = 'direct' | 'pooled'

export type MigrationPlan =
  | { run: false; reason: string }
  | { run: true; url: string; connection: Connection }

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
  return { run: true, url, connection }
}

/**
 * Any number that two builds agree on. Two production builds that run
 * at once take turns: the second finds nothing left to apply.
 */
const MIGRATION_LOCK = 20_261_203

/**
 * Applies every pending migration in one transaction, on one client.
 * On a direct connection it first takes a lock for the whole run. That
 * lock belongs to the session, which a direct connection is: a pooler
 * in transaction mode would lend the session to someone else, so there
 * is no lock through DATABASE_URL.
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
    await migrate(drizzle(client), { migrationsFolder })
  } finally {
    // Ending the session ends its lock as well
    await client.end()
  }
}

export async function runDeployMigration(
  env: Record<string, string | undefined>,
  options: {
    apply?: (url: string, connection: Connection) => Promise<void>
    log?: (line: string) => void
  } = {}
): Promise<MigrationPlan> {
  const { apply = applyMigrations, log = console.log } = options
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
  log('deploy:migrate: migrations are up to date.')
  return plan
}

const runDirectly =
  process.argv[1] !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])

if (runDirectly) {
  runDeployMigration(process.env).catch((error: unknown) => {
    // The message names settings, never their values
    console.error(
      `deploy:migrate: ${error instanceof Error ? error.message : String(error)}`
    )
    process.exitCode = 1
  })
}
