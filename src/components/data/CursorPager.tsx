'use client'

import { ChevronRight, ChevronsLeft } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { Button, cn } from '@acme/ui'

export interface CursorPagerProps {
  /** The page shown and how to move, from useUrlState. */
  state: {
    cursor: string | null
    setCursor(cursor: string | null): void
  }
  /**
   * The `nextCursor` the server sent with the page shown. Null on the
   * last page, and undefined while the first answer loads.
   */
  nextCursor: string | null | undefined
  /**
   * True while the page for the URL's cursor is not on screen yet:
   * `query.isPending || query.isPlaceholderData`. Next waits meanwhile,
   * and focus moves only once the new page shows.
   */
  loading?: boolean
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

/** How long a page that was asked for is waited for, to give it focus. */
const WAIT_MS = 10_000

/**
 * Moves through a list that the server pages by key: Next, and back to
 * the first page. The cursor is kept in the URL, so a page can be
 * linked to and Back returns to the page before.
 *
 * There are no page numbers and no Previous: a cursor only knows where
 * its page ends. Back in the browser goes to the page before.
 *
 * Focus moves to `focusTarget` only once the page that was asked for
 * is on screen: the URL holds its cursor and it is no longer loading.
 * Keep the page before on screen while the next one loads
 * (placeholderData: keepPreviousData) and pass `loading`.
 *
 * A cursor the server refuses, from an old link, answers 422. The list
 * then shows its error, and First page is still here to start again.
 */
export function CursorPager({
  state,
  nextCursor,
  loading = false,
  focusTarget,
  label = 'Pages',
  className,
}: CursorPagerProps) {
  const asked = useRef<{ cursor: string | null; until: number } | null>(null)
  const shown = !loading && nextCursor !== undefined

  // After each render: once the page that was asked for is on screen,
  // give it focus. The old page, or a skeleton while the new one loads,
  // never gets it.
  useEffect(() => {
    const wanted = asked.current
    if (!wanted || !focusTarget) return
    if (Date.now() > wanted.until) {
      asked.current = null
      return
    }
    if (state.cursor !== wanted.cursor || !shown) return
    const target = document.getElementById(focusTarget)
    if (!target) return
    asked.current = null
    target.focus()
  })

  const onFirstPage = state.cursor === null
  if (onFirstPage && !nextCursor) return null

  const move = (cursor: string | null) => {
    asked.current = { cursor, until: Date.now() + WAIT_MS }
    state.setCursor(cursor)
  }

  return (
    <nav
      aria-label={label}
      // On the side the hand is on, under the end of the last row
      className={cn('flex flex-wrap items-center justify-end gap-2', className)}
    >
      {!onFirstPage && (
        <Button variant="outline" size="sm" onClick={() => move(null)}>
          <ChevronsLeft aria-hidden />
          First page
        </Button>
      )}
      {nextCursor && (
        <Button
          variant="outline"
          size="sm"
          // While the next page loads, nextCursor may still be the one
          // just asked for: a second click must not ask for it again
          loading={loading}
          onClick={() => move(nextCursor)}
        >
          Next
          <ChevronRight aria-hidden />
        </Button>
      )}
    </nav>
  )
}
