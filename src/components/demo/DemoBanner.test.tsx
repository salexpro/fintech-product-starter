import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))

vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { DEMO_BANNER_TEXT, DemoBanner } from './DemoBanner'

beforeEach(() => {
  demo.on = false
})

describe('DemoBanner', () => {
  it('says that the money and market data are simulated and reset nightly', () => {
    demo.on = true
    render(<DemoBanner />)
    expect(
      screen.getByText('Simulated money and market data. Resets nightly.')
    ).toBeVisible()
    expect(DEMO_BANNER_TEXT).toBe(
      'Simulated money and market data. Resets nightly.'
    )
  })

  it('is a labelled part of the page, not an alert a screen reader breaks in with', () => {
    demo.on = true
    const { container } = render(<DemoBanner />)
    expect(screen.getByRole('complementary', { name: 'Demo' })).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(container.querySelector('[aria-live]')).toBeNull()
  })

  it('cannot be dismissed', () => {
    demo.on = true
    render(<DemoBanner />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('stays in the flow of the page, so it never covers the header below it', () => {
    demo.on = true
    render(<DemoBanner />)
    const banner = screen.getByRole('complementary', { name: 'Demo' })
    expect(banner.className).not.toMatch(/\b(fixed|sticky|absolute)\b/)
  })

  it('marks itself for the frames below it, which leave it its height', () => {
    demo.on = true
    render(<DemoBanner />)
    expect(screen.getByRole('complementary', { name: 'Demo' })).toHaveAttribute(
      'data-demo-banner'
    )
  })

  it('renders nothing outside demo mode', () => {
    const { container } = render(<DemoBanner />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText(DEMO_BANNER_TEXT)).toBeNull()
  })
})
