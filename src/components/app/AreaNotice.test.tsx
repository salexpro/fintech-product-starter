import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { AreaNotice } from './AreaNotice'

describe('the notice for an area that cannot be shown', () => {
  it('tells a customer the console is for staff, and leads out of it', () => {
    render(<AreaNotice kind="forbidden" />)
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'You do not have access to this area',
      })
    ).toBeVisible()
    expect(screen.getByText(/The ops console is for staff\./)).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Go to the home page' })
    ).toHaveAttribute('href', '/')
  })

  it('tells staff that a page is for another role, and keeps them in the console', () => {
    render(<AreaNotice kind="no_permission" />)
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Your role does not open this page',
      })
    ).toBeVisible()
    // They are staff: never "the console is for staff"
    expect(screen.queryByText(/for staff/)).toBeNull()
    expect(screen.getByText(/ask an ops admin/)).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Back to the console' })
    ).toHaveAttribute('href', '/ops')
  })

  it('is the main part of the page only where it stands in for a whole area', () => {
    const { unmount } = render(<AreaNotice kind="forbidden" standalone />)
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main')
    unmount()
    render(<AreaNotice kind="no_permission" />)
    expect(screen.queryByRole('main')).toBeNull()
  })
})
