import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

import {
  DeployMigrationError,
  describeFailure,
  planDeployMigration,
  runDeployMigration,
} from './migrate'

// The migration step of a deployment's build: when it runs, through
// which connection, and that it does nothing otherwise.

const DIRECT = 'postgres://owner:direct-secret@db.example.org/app'
const POOLED = 'postgres://owner:pooled-secret@pool.example.org/app'

const production = {
  MIGRATE_ON_DEPLOY: 'on',
  VERCEL_ENV: 'production',
  DATABASE_URL: POOLED,
  DATABASE_URL_UNPOOLED: DIRECT,
}

async function run(env: Record<string, string | undefined>) {
  const apply = vi.fn(async () => {})
  const verify = vi.fn(async () => {})
  const lines: string[] = []
  const plan = await runDeployMigration(env, {
    apply,
    verify,
    log: (line) => lines.push(line),
  })
  return { plan, apply, verify, output: lines.join('\n') }
}

describe('the deploy migration', () => {
  it('runs for the production deployment when turned on, through the direct connection', async () => {
    const { plan, apply, verify, output } = await run(production)
    expect(plan).toEqual({
      run: true,
      url: DIRECT,
      connection: 'direct',
      appUrl: POOLED,
    })
    expect(apply).toHaveBeenCalledExactlyOnceWith(DIRECT, 'direct')
    // Then it checks that the app's own database is the one migrated
    expect(verify).toHaveBeenCalledExactlyOnceWith(POOLED)
    expect(apply.mock.invocationCallOrder[0]).toBeLessThan(
      verify.mock.invocationCallOrder[0]
    )
    expect(output).toContain('migrations are up to date')
  })

  it('fails the build when the app would reach another database than the one migrated', async () => {
    const verify = vi.fn(async () => {
      throw new DeployMigrationError('not the same database')
    })
    await expect(
      runDeployMigration(production, {
        apply: async () => {},
        verify,
        log: () => {},
      })
    ).rejects.toThrow('not the same database')
  })

  it('fails, not skips, on a Vercel build that says nothing of its environment', () => {
    expect(() =>
      planDeployMigration({
        ...production,
        VERCEL: '1',
        VERCEL_ENV: undefined,
      })
    ).toThrow(/VERCEL_ENV is not set/)
    // Off, it stays off
    expect(
      planDeployMigration({ VERCEL: '1', MIGRATE_ON_DEPLOY: 'off' }).run
    ).toBe(false)
  })

  it('fails when only the direct connection string is set: the app would reach no database', () => {
    expect(() =>
      planDeployMigration({ ...production, DATABASE_URL: undefined })
    ).toThrow(/DATABASE_URL is not set/)
  })

  it('falls back to DATABASE_URL without a direct connection string, and says so', async () => {
    const { apply, output } = await run({
      ...production,
      DATABASE_URL_UNPOOLED: undefined,
    })
    expect(apply).toHaveBeenCalledExactlyOnceWith(POOLED, 'pooled')
    expect(output).toContain('DATABASE_URL_UNPOOLED is not set')
  })

  it.each([
    ['unset', undefined],
    ['off', 'off'],
    ['empty', ''],
  ])('does nothing when the setting is %s', async (_name, setting) => {
    const { plan, apply, output } = await run({
      ...production,
      MIGRATE_ON_DEPLOY: setting,
    })
    expect(plan.run).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(output).toBe(
      'deploy:migrate: nothing to do, MIGRATE_ON_DEPLOY is not on.'
    )
  })

  it.each([
    ['a preview', 'preview'],
    ['a local build', undefined],
    ['development', 'development'],
  ])('does nothing for %s, even when turned on', async (_name, vercelEnv) => {
    const { plan, apply, output } = await run({
      ...production,
      VERCEL_ENV: vercelEnv,
    })
    expect(plan.run).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(output).toContain('this is not the production deployment')
  })

  it('fails the build on a setting it cannot read, without a connection string in the message', async () => {
    const failures = [
      { ...production, MIGRATE_ON_DEPLOY: 'yes' },
      {
        ...production,
        DATABASE_URL: undefined,
        DATABASE_URL_UNPOOLED: undefined,
      },
      {
        ...production,
        DATABASE_URL_UNPOOLED: 'mysql://owner:direct-secret@db',
      },
    ]
    for (const env of failures) {
      const apply = vi.fn(async () => {})
      const failed = runDeployMigration(env, { apply, log: () => {} })
      await expect(failed).rejects.toThrow(DeployMigrationError)
      await failed.catch((error: Error) => {
        expect(error.message).not.toMatch(/secret|owner|example\.org/)
      })
      expect(apply).not.toHaveBeenCalled()
    }
  })

  it('reads VERCEL_ENV, not VERCEL_TARGET_ENV, so a custom environment is not production', () => {
    expect(
      planDeployMigration({
        ...production,
        VERCEL_ENV: 'preview',
        VERCEL_TARGET_ENV: 'production',
      }).run
    ).toBe(false)
  })
})

describe('describeFailure', () => {
  it("says what the database said, with its code, under the ORM's own words", () => {
    const cause = Object.assign(
      new Error('relation "customers" already exists'),
      {
        code: '42P07',
      }
    )
    const error = new Error(
      'Failed query: CREATE TABLE "customers" (\n"id" uuid)\nparams: ',
      { cause }
    )
    expect(describeFailure(error)).toBe(
      'Failed query: CREATE TABLE "customers" (. The database said: relation "customers" already exists (42P07).'
    )
  })

  it('never prints a connection string', () => {
    const error = new Error(`connect failed for ${DIRECT}`, {
      cause: new Error(`password authentication failed: ${POOLED}`),
    })
    const text = describeFailure(error)
    expect(text).not.toMatch(/secret|owner/)
    expect(text).toContain('[connection string]')
  })

  it('takes anything thrown', () => {
    expect(describeFailure('plain')).toBe('plain')
  })
})

describe('the script', () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url))
  const script = join(repo, 'scripts/deploy/migrate.ts')

  it('never seeds: it imports nothing that does', () => {
    const source = readFileSync(script, 'utf8')
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map(
      (match) => match[1]
    )
    expect(imports.length).toBeGreaterThan(0)
    for (const specifier of imports) expect(specifier).not.toMatch(/seed/)
  })

  /** Runs the script as pnpm deploy:migrate does, with only these settings. */
  function deployMigrate(settings: Record<string, string>) {
    return spawnSync(
      process.execPath,
      [
        join(repo, 'node_modules/tsx/dist/cli.mjs'),
        '--conditions=react-server',
        script,
      ],
      {
        cwd: repo,
        env: { PATH: process.env.PATH, NODE_ENV: 'production', ...settings },
        encoding: 'utf8',
      }
    )
  }

  it('passes with nothing to do, as pnpm deploy:migrate runs it, without a database', () => {
    const result = deployMigrate({
      VERCEL_ENV: 'preview',
      MIGRATE_ON_DEPLOY: 'on',
    })
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('this is not the production deployment')
    expect(result.status).toBe(0)
  })

  it('fails with the reason, and an exit code, on a bad setting', () => {
    const result = deployMigrate({ MIGRATE_ON_DEPLOY: 'yes' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('MIGRATE_ON_DEPLOY must be on or off.')
  })
})
