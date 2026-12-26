import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ColumnsSkeleton, PageSkeleton } from './PageSkeleton'

describe('a page that is on its way', () => {
  it.each([
    ['in one column', <PageSkeleton key="one" />],
    ['in two', <ColumnsSkeleton key="two" />],
  ])('says so once, and nothing else, %s', (_, skeleton) => {
    const { container } = render(skeleton)
    expect(screen.getByRole('status')).toHaveTextContent('Loading the page')
    expect(container.textContent).toBe('Loading the page')
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true')
  })

  it('has the way back only where the page has one', () => {
    const blocks = (ui: React.ReactElement) => {
      const { container, unmount } = render(ui)
      const count = container.querySelectorAll('[aria-hidden]').length
      unmount()
      return count
    }
    expect(blocks(<ColumnsSkeleton />)).toBe(
      blocks(<ColumnsSkeleton back={false} />) + 1
    )
  })
})
