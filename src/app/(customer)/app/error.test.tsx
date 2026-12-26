import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import PageError from './error'

describe('a page of the app that could not be made', () => {
  it('says so as the heading of the page, with the reference of the log', () => {
    const error = Object.assign(new Error('secret'), { digest: '255260188' })
    render(<PageError error={error} retry={() => {}} />)
    expect(
      screen.getByRole('heading', { level: 1, name: 'This page did not load' })
    ).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'quote this reference: 255260188'
    )
    expect(document.body).not.toHaveTextContent('secret')
  })

  it('asks for the page again on request', async () => {
    const retry = vi.fn()
    render(<PageError error={new Error('x')} retry={retry} />)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })
})
