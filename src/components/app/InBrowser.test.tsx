import { render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { InBrowser } from './InBrowser'

const page = (
  <InBrowser>
    <p>Dec 30, 2026, 4:50 PM</p>
  </InBrowser>
)

describe('InBrowser', () => {
  it('leaves what is in it out of the HTML of the server, which does not know the zone of the reader', () => {
    expect(renderToString(page)).not.toContain('4:50 PM')
  })

  it('draws it at once in the browser', () => {
    render(page)
    expect(screen.getByText('Dec 30, 2026, 4:50 PM')).toBeVisible()
  })
})
