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
  it('says in demo mode that the demo people are picked on the demo page', async () => {
    demo.on = true
    await renderPage()
    expect(
      screen.getByText(/The demo people are signed in from/)
    ).toHaveTextContent(
      'This is the demo. The demo people are signed in from the demo page, not with a password here.'
    )
    expect(screen.getByRole('link', { name: 'the demo page' })).toHaveAttribute(
      'href',
      '/demo'
    )
  })

  it('says nothing of the demo outside demo mode', async () => {
    await renderPage()
    expect(screen.queryByText(/demo people/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeVisible()
  })
})
