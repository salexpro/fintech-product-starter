import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { authTwoFactor, customers } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { PERSONA_PASSWORD } from './credentials'
import { demoMeta } from './meta'
import { checkWorld, hasDemoWorld } from './world'

// `pnpm demo:seed` and `pnpm demo:reset` as scripts, on databases of
// their own: the first build of the demo world, and a reset by hand.

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

let demo: TestDb
let unmarked: TestDb
let slow: TestDb

/** The deployment's own secret, and another one a script might be given. */
const DEPLOYMENT_SECRET = 'test-only-demo-secret-demo-secret-0001'
const OTHER_SECRET = 'test-only-another-secret-another-secret'
// A folder with no .env files, so only what a test passes is set
let cwd: string

beforeAll(async () => {
  ;[demo, unmarked, slow] = await Promise.all([
    createTestDb(),
    createTestDb(),
    createTestDb(),
  ])
  cwd = mkdtempSync(join(tmpdir(), 'demo-world-'))
})

afterAll(async () => {
  rmSync(cwd, { recursive: true, force: true })
  await Promise.all([demo.close(), unmarked.close(), slow.close()])
})

/**
 * Runs a script as its pnpm command does, in demo mode, on `db`, with
 * the deployment's secret unless `settings` say otherwise.
 */
function run(
  script: string,
  db: TestDb,
  settings: Record<string, string> = {}
) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of Object.keys(env)) {
    if (/^(DEMO_MODE|CRON_SECRET|AUTH_.*|.*_PROVIDER)$/.test(name)) {
      delete env[name]
    }
  }
  const result = spawnSync(
    process.execPath,
    [
      TSX,
      '--tsconfig',
      join(repo, 'tsconfig.json'),
      '--conditions=react-server',
      join(repo, script),
    ],
    {
      cwd,
      env: {
        ...env,
        NODE_ENV: 'development',
        DEMO_MODE: 'on',
        DATABASE_URL: db.url,
        CRON_SECRET: 'test-only-cron-secret-0001',
        AUTH_SECRET: DEPLOYMENT_SECRET,
        ...settings,
      },
      encoding: 'utf8',
      timeout: 120_000,
    }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** The stored authenticator secrets, as they are. */
const twoFactorSecrets = async (db: TestDb) =>
  (
    await db.db
      .select({ userId: authTwoFactor.userId, secret: authTwoFactor.secret })
      .from(authTwoFactor)
  ).sort((a, b) => a.userId.localeCompare(b.userId))

describe('pnpm demo:seed', () => {
  it('builds the demo world after it marks the database', async () => {
    const { status, output } = run('scripts/demo/seed.ts', demo)
    expect(output).toContain('The demo world is built.')
    expect(status).toBe(0)
    expect(output).not.toContain(PERSONA_PASSWORD)
    expect(await demoMeta(demo.db)).toMatchObject({ epoch: 1, resetAt: null })
    expect(await hasDemoWorld(demo.db)).toBe(true)
    await checkWorld(demo.db, { now: new Date() })
  }, 150_000)

  it('leaves a world that is there already, and says how to build it again', async () => {
    const before = await demoMeta(demo.db)
    const { status, output } = run('scripts/demo/seed.ts', demo)
    expect(status).toBe(0)
    expect(output).toContain(
      'The demo world is there already. Run pnpm demo:reset to build it again.'
    )
    expect(await demoMeta(demo.db)).toEqual(before)
    await checkWorld(demo.db, { now: new Date() })
  }, 150_000)
})

describe('the scripts given another AUTH_SECRET than the one the database was set up with', () => {
  const KEY_REFUSAL =
    "The demo people's authenticators in this database were written with another AUTH_SECRET, and this one cannot read them. The scripts are for a database on this machine, with the settings it was set up with. A deployment is reset through its route or the fallback workflow, which use its own secret."

  it('pnpm demo:reset refuses, and changes nothing', async () => {
    const before = await demoMeta(demo.db)
    const { status, output } = run('scripts/demo/reset.ts', demo, {
      AUTH_SECRET: OTHER_SECRET,
    })
    expect(status).toBe(1)
    expect(output.trim()).toBe(KEY_REFUSAL)
    expect(await demoMeta(demo.db)).toEqual(before)
    await checkWorld(demo.db, { now: new Date() })
  }, 150_000)

  it('pnpm demo:seed refuses before it writes the personas again', async () => {
    const before = await demoMeta(demo.db)
    const secrets = await twoFactorSecrets(demo)
    const { status, output } = run('scripts/demo/seed.ts', demo, {
      AUTH_SECRET: OTHER_SECRET,
    })
    expect(status).toBe(1)
    expect(output.trim()).toBe(KEY_REFUSAL)
    expect(await demoMeta(demo.db)).toEqual(before)
    expect(await twoFactorSecrets(demo)).toEqual(secrets)
  }, 150_000)
})

describe('pnpm demo:seed with a slow mock', () => {
  it('builds the world when the mock providers take ten minutes', async () => {
    const { status, output } = run('scripts/demo/seed.ts', slow, {
      MOCK_SETTLE_SECONDS: '600',
    })
    expect(output).toContain('The demo world is built.')
    expect(status).toBe(0)
  }, 150_000)
})

describe('pnpm demo:reset', () => {
  it('resets the demo database, and moves the epoch on', async () => {
    const { status, output } = run('scripts/demo/reset.ts', demo)
    expect(output).toMatch(
      /^The demo was reset in \d+ ms\. This is world 2, built .*\.$/m
    )
    expect(status).toBe(0)
    expect(output).not.toContain(PERSONA_PASSWORD)
    expect(await demoMeta(demo.db)).toMatchObject({ epoch: 2 })
    await checkWorld(demo.db, { now: new Date() })
  }, 150_000)

  it('refuses a database that is not marked as the demo and holds other people, and empties nothing', async () => {
    // A customer of a hosted identity provider
    await unmarked.db.insert(customers).values({ userId: 'hosted_user_1' })
    const { status, output } = run('scripts/demo/reset.ts', unmarked)
    expect(status).toBe(1)
    expect(output.trim()).toBe(
      "This database holds people who are not demo personas, in customers. Only a database with nobody but the demo personas can become the demo's, because the nightly reset empties it. Use a new, empty database for the demo."
    )
    expect(await demoMeta(unmarked.db)).toBeNull()
    expect(await unmarked.db.select().from(customers)).toHaveLength(1)
  }, 150_000)
})
