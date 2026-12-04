import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

const state = vi.hoisted(() => ({
  demo: true,
  user: null as null | { id: string; twoFactorEnabled: boolean },
}))

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () =>
    state.user
      ? {
          status: 'ready',
          session: { user: { ...state.user, name: 'Someone', email: 'x' } },
          roles: [],
          permissions: [],
        }
      : { status: 'signed_out' },
}))
vi.mock('./DemoAuthenticatorPanel', () => ({
  DemoAuthenticatorPanel: () => <p>the panel</p>,
}))

import { DemoAuthenticator } from './DemoAuthenticator'

const persona = (key: string) => PERSONAS.find((p) => p.key === key)!

beforeEach(() => {
  state.demo = true
  state.user = { id: persona('jordan').id, twoFactorEnabled: true }
})

const shows = async () => {
  const element = await DemoAuthenticator()
  if (!element) return false
  render(element)
  return screen.queryByText('the panel') !== null
}

describe('DemoAuthenticator', () => {
  it.each(['jordan', 'riley', 'morgan', 'avery'])(
    'shows the panel to %s, who has an authenticator app',
    async (key) => {
      state.user = { id: persona(key).id, twoFactorEnabled: true }
      expect(await shows()).toBe(true)
    }
  )

  it('shows nothing outside demo mode', async () => {
    state.demo = false
    expect(await shows()).toBe(false)
  })

  it('shows nothing to a persona without an authenticator app', async () => {
    state.user = { id: persona('sam').id, twoFactorEnabled: false }
    expect(await shows()).toBe(false)
    // Not even once Sam has set up an app of their own: its code is theirs
    state.user = { id: persona('sam').id, twoFactorEnabled: true }
    expect(await shows()).toBe(false)
  })

  it('shows nothing to someone who is not a persona', async () => {
    state.user = { id: 'visitor_1', twoFactorEnabled: false }
    expect(await shows()).toBe(false)
  })

  it('shows nothing when nobody is signed in', async () => {
    state.user = null
    expect(await shows()).toBe(false)
  })
})
