import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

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
// A folder with no .env files, so only what a test passes is set
let cwd: string

beforeAll(async () => {
  ;[demo, unmarked] = await Promise.all([createTestDb(), createTestDb()])
  cwd = mkdtempSync(join(tmpdir(), 'demo-world-'))
})

afterAll(async () => {
  rmSync(cwd, { recursive: true, force: true })
  await Promise.all([demo.close(), unmarked.close()])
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
      timeout: 120_000,
    }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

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

  it('refuses a database that is not marked as the demo, and empties nothing', async () => {
    const { status, output } = run('scripts/demo/reset.ts', unmarked)
    expect(status).toBe(1)
    expect(output.trim()).toBe(
      'This database is not marked as the demo database. Run pnpm demo:seed on it first, in demo mode.'
    )
    expect(await demoMeta(unmarked.db)).toBeNull()
  }, 150_000)
})
