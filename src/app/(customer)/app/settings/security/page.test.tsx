import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

const state = vi.hoisted(() => ({
  demo: false,
  userId: 'user_1',
  enrolled: false,
  passkeys: {} as object | null,
  recovered: false,
  removed: false,
  asked: [] as string[],
}))

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/ask', () => ({
  asks: async (_route: unknown, path: string) => {
    state.asked.push(path)
    return null
  },
}))
// The page only hands them on
vi.mock('~app/api/v1/me/backup-codes/route', () => ({ GET: null }))
vi.mock('~app/api/v1/me/passkeys/route', () => ({ GET: null }))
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
  getRouteRuntime: () => ({
    db: {},
    now: () => new Date(),
    recoveryHoldHours: 24,
    auth: {
      passkeys: state.passkeys,
      recovery: { authenticator: { mayChange: async () => state.recovered } },
    },
  }),
}))
vi.mock('~server/recovery/authenticator', () => ({
  wasSecondFactorRemoved: async () => state.removed,
}))
vi.mock('~components/settings/Passkeys', () => ({
  Passkeys: (props: { canAdd: boolean; nameChoices?: readonly string[] }) => (
    <p>
      passkeys, {props.canAdd ? 'can add' : 'cannot add'},{' '}
      {props.nameChoices ? 'names from a list' : 'names typed'}
    </p>
  ),
}))
vi.mock('~components/settings/AuthenticatorBadge', () => ({
  AuthenticatorBadge: (props: { enrolled: boolean }) => (
    <p>the app is {props.enrolled ? 'on' : 'off'}</p>
  ),
}))
vi.mock('~components/settings/AuthenticatorSetup', () => ({
  AuthenticatorSetupFlow: () => <p>the setup with a password</p>,
}))
vi.mock('~components/demo/DemoAuthenticatorSetup', () => ({
  DemoAuthenticatorSetup: () => <p>the setup without a password</p>,
}))
vi.mock('~components/settings/BackupCodes', () => ({
  BackupCodes: () => <p>the backup codes</p>,
}))
vi.mock('~components/settings/OtherAppSetup', () => ({
  OtherAppSetup: () => <p>the setup of another app</p>,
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
  state.recovered = false
  state.removed = false
  state.asked = []
})

const show = async () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {await SecurityPage()}
    </QueryClientProvider>
  )

describe('the security page, without an authenticator app', () => {
  it('asks for the password first, as anywhere', async () => {
    await show()
    expect(screen.getByText('the setup with a password')).toBeVisible()
  })

  it('says that the money waits again, after staff took the last one away', async () => {
    const cost = /For 24 hours after this nothing can leave your account/
    const { unmount } = await show()
    expect(screen.queryByText(cost)).toBeNull()
    unmount()
    state.removed = true
    await show()
    expect(screen.getByText(cost)).toBeVisible()
  })

  it('starts it without a password for a new customer of the demo', async () => {
    state.demo = true
    state.userId = 'visitor_0000000000000001'
    await show()
    expect(screen.getByText('the setup without a password')).toBeVisible()
    expect(screen.queryByText('the setup with a password')).toBeNull()
  })

  it('sends a demo person to a new customer, as their sign-in stays as it is', async () => {
    state.demo = true
    state.userId = sam.id
    await show()
    expect(
      screen.getByText(/To try setting up an authenticator, start as a new/)
    ).toBeVisible()
    expect(screen.queryByText(/the setup/)).toBeNull()
  })
})

describe('the passkeys on the security page', () => {
  it('can be added once there is an authenticator app', async () => {
    const { unmount } = await show()
    expect(screen.getByText(/passkeys, cannot add, names typed/)).toBeVisible()
    unmount()
    state.enrolled = true
    await show()
    expect(screen.getByText(/passkeys, can add, names typed/)).toBeVisible()
  })

  it('warns a new customer of the demo, and gives names to choose from', async () => {
    state.demo = true
    state.enrolled = true
    state.userId = 'visitor_0000000000000001'
    await show()
    expect(screen.getByText(/can add, names from a list/)).toBeVisible()
    expect(
      screen.getByText(/The demo forgets this passkey tonight\. Your device/)
    ).toBeVisible()
  })

  it('are only explained to a demo person', async () => {
    state.demo = true
    state.enrolled = true
    state.userId = sam.id
    await show()
    expect(screen.queryByText(/^passkeys,/)).toBeNull()
    expect(screen.getByText(/none of them has a passkey/)).toBeVisible()
  })

  it('have no card with a provider that keeps them itself', async () => {
    state.passkeys = null
    await show()
    expect(screen.queryByRole('heading', { name: 'Passkeys' })).toBeNull()
  })
})

describe('the backup codes on the security page', () => {
  it('are there once there is an authenticator app', async () => {
    const { unmount } = await show()
    expect(screen.queryByText('the backup codes')).toBeNull()
    unmount()
    state.enrolled = true
    await show()
    expect(screen.getByRole('heading', { name: 'Backup codes' })).toBeVisible()
    expect(screen.getByText('the backup codes')).toBeVisible()
    expect(screen.queryByText('the setup of another app')).toBeNull()
  })

  it('offer another app to somebody who came in with one', async () => {
    state.enrolled = true
    state.recovered = true
    await show()
    expect(screen.getByText('the setup of another app')).toBeVisible()
    expect(screen.getByText(/Until then the old one still works/)).toBeVisible()
  })

  it('show in the demo for an app of the visitor, and not for a demo person', async () => {
    state.demo = true
    state.enrolled = true
    state.userId = 'visitor_0000000000000001'
    const { unmount } = await show()
    expect(screen.getByText('the backup codes')).toBeVisible()
    expect(screen.getByText(/there is nowhere to use one here/)).toBeVisible()
    unmount()
    state.userId = sam.id
    await show()
    expect(screen.queryByText('the backup codes')).toBeNull()
    expect(screen.getByText(/none of them has backup codes/)).toBeVisible()
  })
})

describe('what the security page brings', () => {
  const codes = '/api/v1/me/backup-codes'
  const passkeys = '/api/v1/me/passkeys'

  it('is what the person has, so nothing on it loads', async () => {
    state.enrolled = true
    await show()
    expect(state.asked).toEqual([codes, passkeys])
  })

  it('leaves out what is not on it', async () => {
    await show()
    expect(state.asked).toEqual([passkeys])
  })

  it('is nothing for a demo person, who has neither', async () => {
    Object.assign(state, { demo: true, enrolled: true, userId: sam.id })
    await show()
    expect(state.asked).toEqual([])
  })
})
