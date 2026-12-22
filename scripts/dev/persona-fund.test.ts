import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// `pnpm persona:fund` runs only against a database on this machine or
// in demo mode. These runs reach no database: the remote one is under
// the reserved .invalid name, and the local one is on a port nothing
// listens on.

const repo = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(repo, 'scripts/dev/persona-fund.ts')
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

const REMOTE = 'postgres://acme:acme@db.invalid:5432/acme'
const LOCAL = 'postgres://acme:acme@127.0.0.1:1/acme'

// A folder with no .env files, so nothing gives the script a database
let cwd: string
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), 'persona-fund-'))
})
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

/** Runs the script as `pnpm persona:fund` does, with only these settings. */
function fund(args: string[], settings: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of Object.keys(env)) {
    if (/^(NODE_ENV|DATABASE_URL|DEMO_MODE|CRON_SECRET|AUTH_.*)$/.test(name)) {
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

describe('pnpm persona:fund', () => {
  it.each([
    [['jordan', '10'], 'development'],
    [['jordan', '50', 'ACUSD'], 'development'],
    [[], 'development'],
    [['jordan', '10'], 'production'],
  ])(
    'refuses a database elsewhere before it looks for it, given %j in %s',
    (args, nodeEnv) => {
      const { status, output } = fund(args, {
        NODE_ENV: nodeEnv,
        DATABASE_URL: REMOTE,
        DEMO_MODE: 'off',
      })
      expect(status).toBe(1)
      expect(output.trim()).toBe(
        "persona:fund is a development tool. It posts ledger entries with no transfer behind them, and it runs only against a database on this machine (localhost, 127.0.0.1 or ::1), or in demo mode against the demo's own database."
      )
    },
    60_000
  )

  it.each([
    [{ NODE_ENV: 'development', DATABASE_URL: LOCAL }, /ECONNREFUSED/],
    [{ NODE_ENV: 'production', DATABASE_URL: LOCAL }, /ECONNREFUSED/],
    [
      { NODE_ENV: 'production', DATABASE_URL: REMOTE, DEMO_MODE: 'on' },
      // A slow network ends in a timeout before it says there is no such name
      /db\.invalid|connection timeout/,
    ],
  ])(
    'goes on to the database on this machine or in demo mode, given %j',
    (settings, reached) => {
      const { status, output } = fund(['jordan', '10'], settings)
      expect(status).toBe(1)
      expect(output).not.toMatch(/development tool/)
      expect(output).toMatch(reached)
    },
    60_000
  )

  it('says so when production names no database', () => {
    const { status, output } = fund(['jordan', '10'], {
      NODE_ENV: 'production',
    })
    expect(status).toBe(1)
    expect(output.trim()).toBe('DATABASE_URL is not set')
  }, 60_000)
})
