import { describe, expect, it } from 'vitest'

import { isCurrentLink } from './shell-link'

describe('the link of the page on screen', () => {
  it('is current on its page and on the pages under it', () => {
    const trade = { href: '/app/trade', label: 'Trade' }
    expect(isCurrentLink('/app/trade', trade)).toBe(true)
    expect(isCurrentLink('/app/trade/ACME', trade)).toBe(true)
    // Begins the same, and is another place
    expect(isCurrentLink('/app/traders', trade)).toBe(false)
  })

  it('is current on its own page only where it is exact', () => {
    const home = { href: '/app', label: 'Home', exact: true }
    expect(isCurrentLink('/app', home)).toBe(true)
    expect(isCurrentLink('/app/trade', home)).toBe(false)
  })

  it('is current on the other pages that belong to it, and under them', () => {
    const more = { href: '/app/more', label: 'More', also: ['/app/onboarding'] }
    expect(isCurrentLink('/app/onboarding', more)).toBe(true)
    expect(isCurrentLink('/app/onboarding/check/1', more)).toBe(true)
    expect(isCurrentLink('/app/convert', more)).toBe(false)
  })
})
