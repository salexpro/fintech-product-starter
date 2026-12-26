import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// `pnpm db:seed` adds the demo people, an ops admin among them with
// public credentials, only to a database on this machine or in demo
// mode. These runs reach no database: the remote one is under the
// reserved .invalid name, and the local one is on a port nothing
// listens on. What matters is what the script decided before that.

const repo = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(repo, 'scripts/db/seed.ts')
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

const REFERENCE_ONLY =
  'This database is not on this machine and demo mode is off, so the seed writes reference data only. The demo people have a public password, and they are added only to a database on this machine or in demo mode.'
const REMOTE = 'postgres://acme:acme@db.invalid:5432/acme'
const LOCAL = 'postgres://acme:acme@127.0.0.1:1/acme'

// A folder with no .env files, so nothing gives the script a setting
let cwd: string
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), 'db-seed-'))
})
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

/** Runs the script as `pnpm db:seed` does, with only these settings. */
function seed(args: string[], settings: Record<string, string>) {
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

describe('pnpm db:seed', () => {
  it.each([
    ['development', [], {}],
    ['development', ['--personas'], { DEMO_MODE: 'off' }],
    ['production', [], {}],
    ['production', ['--personas'], { DEMO_MODE: 'off' }],
  ])(
    'leaves the demo people out of a database elsewhere, in %s, given %j and %j',
    (nodeEnv, args, settings) => {
      const { status, output } = seed(args, {
        NODE_ENV: nodeEnv,
        DATABASE_URL: REMOTE,
        ...settings,
      })
      // The sentence comes first; the database it then reaches for is
      // not there. A slow network says so by a timeout, not by its name.
      expect(output.startsWith(REFERENCE_ONLY)).toBe(true)
      expect(output).toMatch(/db\.invalid|connection timeout/)
      expect(output).not.toMatch(/are in place\.|sign in with/)
      expect(status).toBe(1)
    },
    60_000
  )

  it.each(['development', 'production'])(
    'goes on with the demo people for a database on this machine, in %s',
    (nodeEnv) => {
      const { status, output } = seed([], {
        NODE_ENV: nodeEnv,
        DATABASE_URL: LOCAL,
      })
      expect(output).not.toContain(REFERENCE_ONLY)
      expect(output).toMatch(/ECONNREFUSED/)
      expect(status).toBe(1)
    },
    60_000
  )

  it.each([REMOTE, LOCAL])(
    'refuses in demo mode, before it looks for the database %s',
    (url) => {
      const { status, output } = seed([], {
        NODE_ENV: 'production',
        DEMO_MODE: 'on',
        DATABASE_URL: url,
      })
      expect(output.trim()).toBe(
        "pnpm db:seed does not run in demo mode. The demo's database is set up by a first build, which checks whom the database holds: the reset route on a deployment, or pnpm demo:seed on a database on this machine."
      )
      expect(status).toBe(1)
    },
    60_000
  )

  it('says so when production names no database, before anything else', () => {
    const { status, output } = seed([], { NODE_ENV: 'production' })
    expect(output.trim()).toBe('DATABASE_URL is not set')
    expect(status).toBe(1)
  }, 60_000)
})
