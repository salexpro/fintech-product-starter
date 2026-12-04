import { count, eq, inArray, sql } from 'drizzle-orm'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { authUser, customers, ledgerJournals } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { PERSONA_PASSWORD } from './credentials'
import { demoMeta } from './meta'
import { schemaTables } from './reset'

// `pnpm demo:seed` and `pnpm db:seed`, run as scripts on databases of
// their own. Only the first makes a database the demo's.

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')
const CAPTURE = join(repo, 'test/setup/capture-statements.mjs')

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

let runs = 0

/**
 * Runs a script as its pnpm command does, in demo mode, on `db`, and
 * returns with what it printed the text of every statement it sent.
 */
function run(script: string, db: TestDb, args: string[] = []) {
  runs += 1
  const statements = join(cwd, `statements-${runs}.jsonl`)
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
      ...args,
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
        NODE_OPTIONS: `--import=${CAPTURE}`,
        CAPTURE_STATEMENTS_TO: statements,
      },
      encoding: 'utf8',
      timeout: 90_000,
    }
  )
  let sent: string[] = []
  try {
    sent = readFileSync(statements, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string)
  } catch {
    // It sent nothing
  }
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    sent,
  }
}

/** The statements that write, or that would, among those sent. */
const writes = (sent: string[]) =>
  sent.filter((text) =>
    /^\s*(insert|update|delete|truncate|merge|alter|create|drop)\b|\b(insert\s+into|delete\s+from)\b/i.test(
      text
    )
  )

/**
 * What every table of the database holds, as one hash per table. With
 * the statements a script sent, a refusal is shown to write nothing and
 * to leave every row as it was.
 */
async function contentsOf(db: TestDb): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  for (const table of schemaTables()) {
    const result = await db.db.execute<{ hash: string | null }>(
      sql`select md5(string_agg(t::text, ',' order by t::text)) as hash from ${sql.identifier(table)} t`
    )
    hashes[table] = result.rows[0].hash ?? 'empty'
  }
  return hashes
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

  it('refuses a marked database that now holds someone the demo did not make, and writes nothing', async () => {
    await demo.db.insert(customers).values({ userId: 'product_user_1' })
    const before = await contentsOf(demo)
    const { status, output, sent } = run('scripts/demo/seed.ts', demo)
    expect(status).toBe(1)
    expect(output.trim()).toMatch(
      /^This database holds people the demo did not make, in customers/
    )
    // It read whom the database holds, and wrote nothing
    expect(sent.some((text) => /\bcustomers\b/.test(text))).toBe(true)
    expect(writes(sent)).toEqual([])
    expect(await contentsOf(demo)).toEqual(before)
    await demo.db
      .delete(customers)
      .where(eq(customers.userId, 'product_user_1'))
  }, 120_000)

  it('refuses a database that holds people who are not demo personas, before it writes anything', async () => {
    // A customer whose user lives with a hosted identity provider: there
    // is no auth_user row about them, only the customer
    await taken.db.insert(customers).values({ userId: 'user_hosted_customer' })
    const before = await contentsOf(taken)
    const { status, output, sent } = run('scripts/demo/seed.ts', taken)
    expect(status).toBe(1)
    expect(output.trim()).toBe(
      "This database holds people who are not demo personas, in customers. Only a database with nobody but the demo personas can become the demo's, because the nightly reset empties it. Use a new, empty database for the demo."
    )
    expect(await demoMeta(taken.db)).toBeNull()
    expect(await personasIn(taken)).toBe(0)
    expect(sent.some((text) => /\bcustomers\b/.test(text))).toBe(true)
    expect(writes(sent)).toEqual([])
    expect(await contentsOf(taken)).toEqual(before)
  }, 120_000)
})

describe('pnpm db:seed', () => {
  it('does not run in demo mode, and writes nothing', async () => {
    const { status, output, sent } = run('scripts/db/seed.ts', plain)
    expect(status).toBe(1)
    expect(output).toMatch(/^pnpm db:seed does not run in demo mode\./)
    expect(writes(sent)).toEqual([])
    expect(await personasIn(plain)).toBe(0)
    expect(await demoMeta(plain.db)).toBeNull()
  }, 120_000)
})

describe('pnpm persona:fund in demo mode', () => {
  const journals = async (db: TestDb) =>
    (await db.db.select({ n: count() }).from(ledgerJournals))[0].n

  it("funds a persona on the demo's own database", async () => {
    const before = await journals(demo)
    const { status, output, sent } = run('scripts/dev/persona-fund.ts', demo, [
      'jordan',
      '10',
    ])
    expect(output).toMatch(/Jordan Lee has 10\.00 USD more, settled\./)
    expect(status).toBe(0)
    // The statements are watched: the ones that fund are there
    expect(writes(sent).length).toBeGreaterThan(0)
    expect(await journals(demo)).toBe(before + 2)
  }, 120_000)

  it('refuses a database that is not marked as the demo, and posts nothing', async () => {
    const { status, output, sent } = run('scripts/dev/persona-fund.ts', plain, [
      'jordan',
      '10',
    ])
    expect(status).toBe(1)
    expect(writes(sent)).toEqual([])
    expect(output.trim()).toMatch(
      /^In demo mode this runs only on the demo's database/
    )
    expect(await journals(plain)).toBe(0)
  }, 120_000)

  it('refuses a marked database that holds someone the demo did not make, and posts nothing', async () => {
    await demo.db.insert(customers).values({ userId: 'product_user_2' })
    try {
      const before = await journals(demo)
      const { status, output, sent } = run(
        'scripts/dev/persona-fund.ts',
        demo,
        ['jordan', '10']
      )
      expect(status).toBe(1)
      expect(sent.some((text) => /\bcustomers\b/.test(text))).toBe(true)
      expect(writes(sent)).toEqual([])
      expect(output.trim()).toMatch(
        /^This database holds people the demo did not make, in customers/
      )
      expect(await journals(demo)).toBe(before)
    } finally {
      await demo.db
        .delete(customers)
        .where(eq(customers.userId, 'product_user_2'))
    }
  }, 120_000)
})
