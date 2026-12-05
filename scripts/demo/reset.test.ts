import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { LOCAL_AUTH_SECRET } from '~server/env'

// The refusals of `pnpm demo:reset`, which come before it looks for a
// database. src/server/demo/demo-world-scripts.integration.test.ts runs
// it on a real one.

const repo = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(repo, 'scripts/demo/reset.ts')
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

// Nothing listens here, so a script that tried to connect would fail
// with an error of its own
const NO_DATABASE = 'postgres://demo:demo@127.0.0.1:9/demo'
const CRON_SECRET = 'test-only-cron-secret-0001'

// A folder with no .env files, so nothing gives the script a setting
let cwd: string
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), 'demo-reset-'))
})
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

/** Runs the script as `pnpm demo:reset` does, with only `settings` set. */
function demoReset(settings: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development' }
  for (const name of Object.keys(env)) {
    if (
      /^(DATABASE_URL|DEMO_MODE|CRON_SECRET|AUTH_.*|.*_PROVIDER)$/.test(name)
    ) {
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
    ],
    { cwd, env: { ...env, ...settings }, encoding: 'utf8', timeout: 60_000 }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

describe('pnpm demo:reset', () => {
  it.each([
    [{}],
    [{ DEMO_MODE: 'off' }],
    [{ DEMO_MODE: 'off', NODE_ENV: 'production' }],
    [{ DATABASE_URL: NO_DATABASE, CRON_SECRET }],
  ])(
    'refuses outside demo mode before it looks for a database, given %j',
    (settings) => {
      const { status, output } = demoReset(settings)
      expect(status).toBe(1)
      expect(output.trim()).toBe(
        'pnpm demo:reset empties the database of the public demo and builds its world again, and runs only in demo mode. Set DEMO_MODE=on, with the settings of the demo.'
      )
    },
    60_000
  )

  it("refuses without the deployment's AUTH_SECRET, and never connects", () => {
    for (const [AUTH_SECRET, problem] of [
      [undefined, 'AUTH_SECRET is not set.'],
      [LOCAL_AUTH_SECRET, 'AUTH_SECRET is the public development value.'],
    ] as const) {
      const { status, output } = demoReset({
        DEMO_MODE: 'on',
        DATABASE_URL: NO_DATABASE,
        CRON_SECRET,
        ...(AUTH_SECRET === undefined ? {} : { AUTH_SECRET }),
      })
      expect(status).toBe(1)
      expect(output.trim()).toBe(
        `Refusing to start in demo mode: ${
          AUTH_SECRET === undefined
            ? "AUTH_SECRET is not set. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one. It encrypts the demo people's authenticators."
            : "AUTH_SECRET is the public development value. Set one of its own: on a deployment, the deployment's setting, and for a database on this machine, a new random one."
        }`
      )
      expect(output).toContain(problem)
      expect(output).not.toMatch(/ECONNREFUSED|local-development-only/)
    }
  }, 120_000)

  it('refuses the settings the app would not start on in demo mode', () => {
    const { status, output } = demoReset({ DEMO_MODE: 'on' })
    expect(status).toBe(1)
    expect(output.trim()).toMatch(
      /^Refusing to start in demo mode: DATABASE_URL is not set\./
    )
    expect(output).not.toMatch(/ECONNREFUSED/)
  }, 60_000)
})
