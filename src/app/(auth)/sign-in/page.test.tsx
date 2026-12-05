import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({ status: 'signed_out' }),
}))
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}))

import SignInPage from './page'

beforeEach(() => {
  demo.on = false
})

const renderPage = async () =>
  render(await SignInPage({ searchParams: Promise.resolve({}) }))

describe('the sign-in page', () => {
  it('shows no form in demo mode, only the way to the demo page', async () => {
    demo.on = true
    await renderPage()
    expect(
      screen.getByText(/In the demo nobody signs in with a password/)
    ).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Go to the demo page' })
    ).toHaveAttribute('href', '/demo')
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Email' })).toBeNull()
  })

  it('says nothing of the demo outside demo mode', async () => {
    await renderPage()
    expect(screen.queryByText(/demo people/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeVisible()
  })
})
