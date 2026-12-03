import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// `pnpm db:seed --personas` in production, which would put the personas
// and their public credentials, an ops admin among them, into the
// database. These runs have no database: a refusal comes before the
// script looks for one.

const repo = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(repo, 'scripts/db/seed.ts')
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

const REFUSAL =
  'pnpm db:seed --personas adds the demo personas, whose password and authenticator secrets are public, and in production it runs only in demo mode. Set up a demo deployment with pnpm demo:seed.'

// A folder with no .env files, so nothing gives the script a setting
let cwd: string
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), 'db-seed-'))
})
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

/** Runs the script as `pnpm db:seed` does, in production, with no database. */
function seed(args: string[], settings: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' }
  for (const name of Object.keys(env)) {
    if (/^(DATABASE_URL|DEMO_MODE|CRON_SECRET|AUTH_.*)$/.test(name)) {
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
      SCRIPT,
      ...args,
    ],
    { cwd, env: { ...env, ...settings }, encoding: 'utf8', timeout: 60_000 }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

describe('pnpm db:seed --personas in production', () => {
  it.each([[{}], [{ DEMO_MODE: 'off' }]])(
    'refuses outside demo mode before it looks for a database, given %j',
    (settings) => {
      const { status, output } = seed(['--personas'], settings)
      expect(status).toBe(1)
      expect(output.trim()).toBe(REFUSAL)
    },
    60_000
  )

  it('goes on in demo mode, as far as the missing database', () => {
    const { status, output } = seed(['--personas'], { DEMO_MODE: 'on' })
    expect(status).toBe(1)
    expect(output).not.toContain(REFUSAL)
    expect(output).toMatch(/DATABASE_URL is not set/)
  }, 60_000)

  it('does not refuse a plain run, which leaves the personas out', () => {
    const { status, output } = seed([])
    expect(status).toBe(1)
    expect(output).not.toContain(REFUSAL)
    expect(output).toMatch(/DATABASE_URL is not set/)
  }, 60_000)
})
