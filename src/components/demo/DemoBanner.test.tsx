import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
const route = vi.hoisted(() => ({ pathname: '/app' }))

vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }))

import { DEMO_BANNER_TEXT, DemoBanner } from './DemoBanner'

beforeEach(() => {
  demo.on = false
  route.pathname = '/app'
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
    // Its one link leads to /demo, and the banner stays
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it.each(['/app', '/app/transfers/tr_1', '/ops', '/ops/holds'])(
    'links to /demo to switch person, on %s',
    (pathname) => {
      demo.on = true
      route.pathname = pathname
      render(<DemoBanner />)
      const banner = screen.getByRole('complementary', { name: 'Demo' })
      const link = screen.getByRole('link', { name: 'Switch person' })
      expect(banner).toContainElement(link)
      expect(link).toHaveAttribute('href', '/demo')
      expect(link).toBeVisible()
    }
  )

  it('underlines the link, which sits in running text', () => {
    demo.on = true
    render(<DemoBanner />)
    const link = screen.getByRole('link', { name: 'Switch person' })
    expect(link.className).toMatch(/(^|\s)underline(\s|$)/)
    // Never broken between its two words on a narrow screen
    expect(link.className).toMatch(/(^|\s)whitespace-nowrap(\s|$)/)
  })

  it('can be reached with the keyboard', async () => {
    demo.on = true
    const user = userEvent.setup()
    render(<DemoBanner />)
    await user.tab()
    expect(screen.getByRole('link', { name: 'Switch person' })).toHaveFocus()
  })

  it('leaves the landing page alone, which is about the starter and shows no money to act on', () => {
    demo.on = true
    route.pathname = '/'
    const { container } = render(<DemoBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each(['/demo', '/sign-in', '/application'])(
    'has no link on %s, where nobody is in the app as a person',
    (pathname) => {
      demo.on = true
      route.pathname = pathname
      render(<DemoBanner />)
      expect(screen.getByText(DEMO_BANNER_TEXT)).toBeVisible()
      expect(screen.queryByRole('link')).toBeNull()
    }
  )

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

  it.each(['/app', '/ops', '/'])(
    'renders nothing outside demo mode, on %s',
    (pathname) => {
      route.pathname = pathname
      const { container } = render(<DemoBanner />)
      expect(container).toBeEmptyDOMElement()
      expect(screen.queryByText(DEMO_BANNER_TEXT)).toBeNull()
      expect(screen.queryByRole('link', { name: 'Switch person' })).toBeNull()
    }
  )
})
