'use client'

import { ChevronRight, ChevronsLeft } from 'lucide-react'

import { Button, cn, useFocusAfter } from '@acme/ui'

export interface CursorPagerProps {
  /** The page shown and how to move, from useUrlState. */
  state: {
    cursor: string | null
    setCursor(cursor: string | null): void
  }
  /**
   * The `nextCursor` the server sent with the page shown. Null on the
   * last page, and undefined while the page loads.
   */
  nextCursor: string | null | undefined
  /**
   * The id of the element that takes focus once the new page shows,
   * such as the DataTable's. Without it, focus stays on the button, or
   * falls to the page when the button goes on the last page.
   */
  focusTarget?: string
  /** Names the pager for screen readers. */
  label?: string
  className?: string
}

/**
 * Moves through a list that the server pages by key: Next, and back to
 * the first page. The cursor is kept in the URL, so a page can be
 * linked to and Back returns to the page before.
 *
 * There are no page numbers and no Previous: a cursor only knows where
 * its page ends. Back in the browser goes to the page before.
 *
 * A cursor the server refuses, from an old link, answers 422. The list
 * then shows its error, and First page is still here to start again.
 */
export function CursorPager({
  state,
  nextCursor,
  focusTarget,
  label = 'Pages',
  className,
}: CursorPagerProps) {
  const focusAfter = useFocusAfter()
  const onFirstPage = state.cursor === null
  if (onFirstPage && !nextCursor) return null

  const move = (cursor: string | null) => {
    state.setCursor(cursor)
    if (focusTarget) focusAfter(() => document.getElementById(focusTarget))
  }

  return (
    <nav
      aria-label={label}
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      {!onFirstPage && (
        <Button variant="outline" size="sm" onClick={() => move(null)}>
          <ChevronsLeft aria-hidden />
          First page
        </Button>
      )}
      {nextCursor && (
        <Button variant="outline" size="sm" onClick={() => move(nextCursor)}>
          Next
          <ChevronRight aria-hidden />
        </Button>
      )}
    </nav>
  )
}
