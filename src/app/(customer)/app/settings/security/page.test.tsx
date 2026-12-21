import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

const state = vi.hoisted(() => ({
  demo: false,
  userId: 'user_1',
  enrolled: false,
  passkeys: {} as object | null,
}))

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: {
      user: {
        id: state.userId,
        name: 'Someone',
        email: 'someone@example.org',
        twoFactorEnabled: state.enrolled,
      },
    },
    roles: ['customer'],
    permissions: [],
  }),
}))
vi.mock('~server/http/runtime', () => ({
  getRouteRuntime: () => ({ auth: { passkeys: state.passkeys } }),
}))
vi.mock('~components/settings/Passkeys', () => ({
  Passkeys: (props: { canAdd: boolean; nameChoices?: readonly string[] }) => (
    <p>
      passkeys, {props.canAdd ? 'can add' : 'cannot add'},{' '}
      {props.nameChoices ? 'names from a list' : 'names typed'}
    </p>
  ),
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
  state.enrolled = false
  state.passkeys = {}
})

describe('the security page, without an authenticator app', () => {
  it('asks for the password first, as anywhere', async () => {
    render((await SecurityPage())!)
    expect(screen.getByText('the setup with a password')).toBeVisible()
  })

  it('starts it without a password for a new customer of the demo', async () => {
    state.demo = true
    state.userId = 'visitor_0000000000000001'
    render((await SecurityPage())!)
    expect(screen.getByText('the setup without a password')).toBeVisible()
    expect(screen.queryByText('the setup with a password')).toBeNull()
  })

  it('sends a demo person to a new customer, as their sign-in stays as it is', async () => {
    state.demo = true
    state.userId = sam.id
    render((await SecurityPage())!)
    expect(
      screen.getByText(/To try setting up an authenticator, start as a new/)
    ).toBeVisible()
    expect(screen.queryByText(/the setup/)).toBeNull()
  })
})

describe('the passkeys on the security page', () => {
  it('can be added once there is an authenticator app', async () => {
    const { unmount } = render((await SecurityPage())!)
    expect(screen.getByText(/passkeys, cannot add, names typed/)).toBeVisible()
    unmount()
    state.enrolled = true
    render((await SecurityPage())!)
    expect(screen.getByText(/passkeys, can add, names typed/)).toBeVisible()
    // What losing everything means, before it happens
    expect(screen.getByText(/there is no way back in\./)).toBeVisible()
  })

  it('warns a new customer of the demo, and gives names to choose from', async () => {
    state.demo = true
    state.enrolled = true
    state.userId = 'visitor_0000000000000001'
    render((await SecurityPage())!)
    expect(screen.getByText(/can add, names from a list/)).toBeVisible()
    expect(
      screen.getByText(/The demo forgets this passkey tonight\. Your device/)
    ).toBeVisible()
  })

  it('are only explained to a demo person', async () => {
    state.demo = true
    state.enrolled = true
    state.userId = sam.id
    render((await SecurityPage())!)
    expect(screen.queryByText(/^passkeys,/)).toBeNull()
    expect(screen.getByText(/none of them has a passkey/)).toBeVisible()
  })

  it('have no card with a provider that keeps them itself', async () => {
    state.passkeys = null
    render((await SecurityPage())!)
    expect(screen.queryByRole('heading', { name: 'Passkeys' })).toBeNull()
  })
})
