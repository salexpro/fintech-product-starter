import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

import {
  DeployMigrationError,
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
  const lines: string[] = []
  const plan = await runDeployMigration(env, {
    apply,
    log: (line) => lines.push(line),
  })
  return { plan, apply, output: lines.join('\n') }
}

describe('the deploy migration', () => {
  it('runs for the production deployment when turned on, through the direct connection', async () => {
    const { plan, apply, output } = await run(production)
    expect(plan).toEqual({ run: true, url: DIRECT, connection: 'direct' })
    expect(apply).toHaveBeenCalledExactlyOnceWith(DIRECT, 'direct')
    expect(output).toContain('migrations are up to date')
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

  it('passes with nothing to do, as pnpm deploy:migrate runs it, without a database', () => {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH }
    const result = spawnSync(
      process.execPath,
      [
        join(repo, 'node_modules/tsx/dist/cli.mjs'),
        '--conditions=react-server',
        script,
      ],
      {
        cwd: repo,
        env: { ...env, VERCEL_ENV: 'preview', MIGRATE_ON_DEPLOY: 'on' },
        encoding: 'utf8',
      }
    )
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('this is not the production deployment')
    expect(result.status).toBe(0)
  })

  it('fails with the reason, and an exit code, on a bad setting', () => {
    const result = spawnSync(
      process.execPath,
      [
        join(repo, 'node_modules/tsx/dist/cli.mjs'),
        '--conditions=react-server',
        script,
      ],
      {
        cwd: repo,
        env: { PATH: process.env.PATH, MIGRATE_ON_DEPLOY: 'yes' },
        encoding: 'utf8',
      }
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('MIGRATE_ON_DEPLOY must be on or off.')
  })
})
