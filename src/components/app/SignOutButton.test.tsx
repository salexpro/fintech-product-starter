import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const signOut = vi.hoisted(() => vi.fn())
vi.mock('~lib/auth/auth-client', () => ({ authClient: { signOut } }))

import { SignOutButton } from './SignOutButton'

let assign: ReturnType<typeof vi.fn>

beforeEach(() => {
  signOut.mockReset()
  signOut.mockResolvedValue(undefined)
  assign = vi.fn()
  vi.spyOn(window, 'location', 'get').mockReturnValue({
    ...window.location,
    assign,
  } as Location)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const renderButton = (to?: string) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SignOutButton to={to} />
    </QueryClientProvider>
  )

describe('SignOutButton', () => {
  it('ends the session and opens sign-in', async () => {
    renderButton()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/sign-in'))
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('opens the page it is given instead, as the demo page in demo mode', async () => {
    renderButton('/demo')
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/demo'))
  })
})
