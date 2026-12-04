import { inArray } from 'drizzle-orm'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { authUser, customers } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { PERSONA_PASSWORD } from './credentials'
import { demoMeta } from './meta'

// `pnpm demo:seed` and `pnpm db:seed`, run as scripts on databases of
// their own. Only the first makes a database the demo's.

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

let demo: TestDb
let plain: TestDb
let taken: TestDb
// A folder with no .env files, so only what a test passes is set
let cwd: string

beforeAll(async () => {
  ;[demo, plain, taken] = await Promise.all([
    createTestDb(),
    createTestDb(),
    createTestDb(),
  ])
  cwd = mkdtempSync(join(tmpdir(), 'demo-seed-'))
})

afterAll(async () => {
  rmSync(cwd, { recursive: true, force: true })
  await Promise.all([demo.close(), plain.close(), taken.close()])
})

/** Runs a script as its pnpm command does, in demo mode, on `db`. */
function run(script: string, db: TestDb) {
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
        AUTH_SECRET: 'test-only-demo-secret-demo-secret-0001',
      },
      encoding: 'utf8',
      timeout: 90_000,
    }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

const personasIn = async (db: TestDb) =>
  (
    await db.db
      .select({ id: authUser.id })
      .from(authUser)
      .where(
        inArray(
          authUser.id,
          PERSONAS.map((persona) => persona.id)
        )
      )
  ).length

describe('pnpm demo:seed', () => {
  it('writes the personas and makes the database the demo, at epoch 1', async () => {
    const before = new Date()
    const { status, output } = run('scripts/demo/seed.ts', demo)
    expect(output).toMatch(/This is the demo database, set up .*, epoch 1\./)
    expect(status).toBe(0)
    // The demo signs people in without a password, so it never prints one
    expect(output).not.toContain(PERSONA_PASSWORD)

    expect(await personasIn(demo)).toBe(PERSONAS.length)
    const meta = await demoMeta(demo.db)
    expect(meta).toMatchObject({ epoch: 1, resetAt: null })
    expect(meta!.seededAt.getTime()).toBeGreaterThanOrEqual(
      before.getTime() - 1000
    )
    expect(meta!.seededAt.getTime()).toBeLessThanOrEqual(Date.now())
  }, 120_000)

  it('can run again, and keeps the record it wrote', async () => {
    const first = await demoMeta(demo.db)
    const { status } = run('scripts/demo/seed.ts', demo)
    expect(status).toBe(0)
    expect(await demoMeta(demo.db)).toEqual(first)
    expect(await personasIn(demo)).toBe(PERSONAS.length)
  }, 120_000)

  it('refuses a database that holds people who are not demo personas, before it writes anything', async () => {
    // A customer whose user lives with a hosted identity provider: there
    // is no auth_user row about them, only the customer
    await taken.db.insert(customers).values({ userId: 'user_hosted_customer' })
    const { status, output } = run('scripts/demo/seed.ts', taken)
    expect(status).toBe(1)
    expect(output.trim()).toBe(
      "This database holds people who are not demo personas, in customers. Only a database with nobody but the demo personas can become the demo's, because the nightly reset empties it. Use a new, empty database for the demo."
    )
    expect(await demoMeta(taken.db)).toBeNull()
    expect(await personasIn(taken)).toBe(0)
  }, 120_000)
})

describe('pnpm db:seed', () => {
  it('never makes a database the demo, even in demo mode', async () => {
    const { status } = run('scripts/db/seed.ts', plain)
    expect(status).toBe(0)
    expect(await personasIn(plain)).toBe(PERSONAS.length)
    expect(await demoMeta(plain.db)).toBeNull()
  }, 120_000)
})
