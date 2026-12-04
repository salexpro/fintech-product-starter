import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

const state = vi.hoisted(() => ({ demo: false, userId: 'user_1' }))

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: {
      user: {
        id: state.userId,
        name: 'Someone',
        email: 'someone@example.org',
        twoFactorEnabled: false,
      },
    },
    roles: ['customer'],
    permissions: [],
  }),
}))
vi.mock('~components/settings/AuthenticatorSetup', () => ({
  AuthenticatorSetupFlow: () => <p>the setup with a password</p>,
}))
vi.mock('~components/demo/DemoAuthenticatorSetup', () => ({
  DemoAuthenticatorSetup: () => <p>the setup without a password</p>,
}))
vi.mock('~components/settings/OtherSessions', () => ({
  OtherSessions: () => <p>other sessions</p>,
}))

import SecurityPage from './page'

const sam = PERSONAS.find((persona) => persona.key === 'sam')!

beforeEach(() => {
  state.demo = false
  state.userId = 'user_1'
})

describe('the security page, without an authenticator app', () => {
  it('asks for the password first, as anywhere', async () => {
    render((await SecurityPage())!)
    expect(screen.getByText('the setup with a password')).toBeVisible()
  })

  it('starts it without a password for a new customer of the demo', async () => {
    state.demo = true
    state.userId = 'visitor_0f3a9c2b11d4e5f6'
    render((await SecurityPage())!)
    expect(screen.getByText('the setup without a password')).toBeVisible()
    expect(screen.queryByText('the setup with a password')).toBeNull()
  })

  it('sends a demo person to a new customer, as their sign-in stays as it is', async () => {
    state.demo = true
    state.userId = sam.id
    render((await SecurityPage())!)
    expect(screen.getByText(/start as a new customer/)).toBeVisible()
    expect(screen.queryByText(/the setup/)).toBeNull()
  })
})
