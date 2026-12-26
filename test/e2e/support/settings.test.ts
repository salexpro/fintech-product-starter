import { afterEach, describe, expect, it, vi } from 'vitest'

import { publicEnvSchema } from '~lib/env'
import {
  demoModeProblems,
  parseServerEnv,
  serverEnvSchema,
  validateEnv,
} from '~server/env'

import {
  appEnv,
  demo,
  demoSettingsFrom,
  settingsFrom,
  SMOKE_TAG,
} from './settings'

/** The config as it is read with these variables set. */
async function configWith(env: Record<string, string>) {
  vi.resetModules()
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  return (await import('../../../playwright.config')).default
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the end-to-end config', () => {
  it('runs only the smoke tests against a deployment, and starts nothing', async () => {
    const config = await configWith({ E2E_BASE_URL: 'https://example.org/' })
    expect(config.use?.baseURL).toBe('https://example.org')
    expect(config.webServer).toBeUndefined()
    expect(config.grep).toBeInstanceOf(RegExp)
    const grep = config.grep as RegExp
    expect(grep.test(`smoke › the landing page ${SMOKE_TAG}`)).toBe(true)
    expect(grep.test('a deposit is pending until the bank settles it')).toBe(
      false
    )
  })

  it('runs every test against the build it starts', async () => {
    const config = await configWith({ E2E_PORT: '3999' })
    expect(config.use?.baseURL).toBe('http://localhost:3999')
    expect(config.grep).toBeUndefined()
    expect(config.webServer).toMatchObject({
      url: 'http://localhost:3999/api/version',
    })
  })
})

describe('the settings of the app under test', () => {
  it('sets every setting the app reads, so none comes from the shell or a .env file', () => {
    const read = [
      ...Object.keys(serverEnvSchema.shape),
      ...Object.keys(publicEnvSchema.shape),
    ]
    // `next start` sets it, and the database scripts run in development
    const set = new Set([...Object.keys(appEnv), 'NODE_ENV'])
    expect(read.filter((name) => !set.has(name))).toEqual([])
  })

  it('sets every setting in the demo run too, with demo mode on and a secret of its own', () => {
    const read = [
      ...Object.keys(serverEnvSchema.shape),
      ...Object.keys(publicEnvSchema.shape),
    ]
    const set = new Set([...Object.keys(demo.appEnv), 'NODE_ENV'])
    expect(read.filter((name) => !set.has(name))).toEqual([])
    expect(demo.appEnv.DEMO_MODE).toBe('on')
    // What the app checks before it starts in demo mode
    expect(
      demoModeProblems(
        parseServerEnv({ ...demo.appEnv, NODE_ENV: 'production' })
      )
    ).toEqual([])
    expect(demo.appEnv.AUTH_SECRET).not.toBe(appEnv.AUTH_SECRET)
    expect(demo.appEnv.AUTH_SECRET.length).toBeGreaterThanOrEqual(32)
    // Its own database, which a reset may drop like the other
    expect(new URL(demo.appEnv.DATABASE_URL).pathname).toMatch(/_e2e$/)
    expect(demo.appEnv.DATABASE_URL).not.toBe(appEnv.DATABASE_URL)
    expect(
      demoSettingsFrom({ E2E_DEMO_AUTH_SECRET: 'x'.repeat(40) }).appEnv
        .AUTH_SECRET
    ).toBe('x'.repeat(40))
  })

  it('keeps the ledger in TigerBeetle when asked to, in a way the app starts with', async () => {
    const { appEnv: env } = settingsFrom({ E2E_LEDGER_STORE: 'tigerbeetle' })
    expect(validateEnv({ ...env, NODE_ENV: 'production' })).toMatchObject({
      LEDGER_STORE: 'tigerbeetle',
      TIGERBEETLE_ADDRESSES: '127.0.0.1:3001',
    })
    // Not the database of a run on Postgres, which the app would refuse
    expect(env.DATABASE_URL).not.toBe(settingsFrom({}).databaseUrl)
    // The app does not start without its database there
    const config = await configWith({ E2E_LEDGER_STORE: 'tigerbeetle' })
    expect(config.webServer).toMatchObject({
      command: expect.stringMatching(
        /build\.ts && .*prepare\.ts && pnpm start/
      ),
    })
  })

  it('points the app at its own address and database', () => {
    const { appEnv: env } = settingsFrom({
      E2E_PORT: '3999',
      E2E_DATABASE_URL: 'postgres://u:p@db:5432/x_e2e',
    })
    expect(env.NEXT_PUBLIC_SITE_URL).toBe('http://localhost:3999')
    expect(env.DATABASE_URL).toBe('postgres://u:p@db:5432/x_e2e')
  })
})
