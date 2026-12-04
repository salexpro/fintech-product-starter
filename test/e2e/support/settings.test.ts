import { afterEach, describe, expect, it, vi } from 'vitest'

import { publicEnvSchema } from '~lib/env'
import { serverEnvSchema } from '~server/env'

import { appEnv, settingsFrom, SMOKE_TAG } from './settings'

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

  it('points the app at its own address and database', () => {
    const { appEnv: env } = settingsFrom({
      E2E_PORT: '3999',
      E2E_DATABASE_URL: 'postgres://u:p@db:5432/x_e2e',
    })
    expect(env.NEXT_PUBLIC_SITE_URL).toBe('http://localhost:3999')
    expect(env.DATABASE_URL).toBe('postgres://u:p@db:5432/x_e2e')
  })
})
