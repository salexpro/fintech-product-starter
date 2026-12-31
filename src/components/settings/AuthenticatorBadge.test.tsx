import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import { meQueryKey } from '~components/auth/use-me'

import { AuthenticatorBadge } from './AuthenticatorBadge'
import { AuthenticatorSetupFlow } from './AuthenticatorSetup'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))

const json = (body: unknown) => Response.json(body)
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const me = (twoFactorEnabled: boolean) => ({
  user: {
    id: 'user_1',
    name: 'Someone',
    email: 'someone@example.org',
    twoFactorEnabled,
  },
  roles: ['customer'],
  permissions: [],
  credentialKind: 'session',
  sessionExpiresAt: '2026-03-02T10:00:00.000Z',
  stepUpEnforced: true,
})

beforeEach(() => void fetchMock.mockReset())

it('says that the app is on as soon as it is, with the codes still to be saved', async () => {
  let isOn = false
  fetchMock.mockImplementation(async (input) => {
    const { pathname } = new URL((input as Request).url)
    if (pathname === '/api/v1/me/authenticator/confirm') {
      isOn = true
      return json({ backupCodes: ['AAAA1-BBBBB'] })
    }
    return json(me(isOn))
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, me(false))
  render(
    <QueryClientProvider client={client}>
      <AuthenticatorBadge enrolled={false} />
      <AuthenticatorSetupFlow
        startWithoutPassword={async () => ({
          ok: true,
          uri: 'otpauth://totp/Acme:a%40example.org?secret=JBSWY3DPEHPK3PXP',
          manualKey: 'JBSWY3DPEHPK3PXP',
        })}
      />
    </QueryClientProvider>
  )
  expect(screen.getByText('Off')).toBeVisible()
  await userEvent.click(
    screen.getByRole('button', { name: 'Set up an authenticator app' })
  )
  expect(screen.getByText('Off')).toBeVisible()
  await userEvent.type(
    await screen.findByLabelText('Authenticator code'),
    '418207'
  )

  expect(await screen.findByText('On')).toBeVisible()
  expect(screen.queryByText('Off')).toBeNull()
  expect(
    screen.getByRole('button', { name: 'I have saved them' })
  ).toBeVisible()
})
