import { describe, expect, it, vi } from 'vitest'

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))
// The instances are made, never used to connect
vi.mock('~server/db/client', () => ({ getDb: () => ({}) }))

import { getBetterAuth } from '~server/auth/better-auth/auth'

import { demoAuth } from './sign-in'

const pluginsOf = (auth: { options: { plugins?: { id: string }[] } }) =>
  (auth.options.plugins ?? []).map((plugin) => plugin.id)

describe("the demo's Better Auth instance", () => {
  it('never copies its cookies into the Next.js cookie store, so a refusal sends none', () => {
    expect(pluginsOf(demoAuth())).not.toContain('next-cookies')
  })

  it('is the app instance in every other way', () => {
    expect(pluginsOf(getBetterAuth())).toContain('next-cookies')
    expect(pluginsOf(demoAuth())).toEqual(
      pluginsOf(getBetterAuth()).filter((id) => id !== 'next-cookies')
    )
    expect(demoAuth()).not.toBe(getBetterAuth())
    expect(demoAuth()).toBe(demoAuth())
  })
})
