import { act, render, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { defineUrlState, useUrlState } from '~lib/url-state'
import { fakeBrowser } from '~test/support/fake-navigation'

import { CursorPager } from './CursorPager'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

const filters = defineUrlState({
  state: z.enum(['open', 'all']).default('open'),
})

/** What the server answers for each page, by the cursor asked with. */
const NEXT: Record<string, string | null> = {
  '': 'page-2',
  'page-2': 'page-3',
  'page-3': null,
}

function Screen({ focus = false }: { focus?: boolean }) {
  const state = useUrlState(filters)
  return (
    <>
      <table id="list" tabIndex={-1} aria-label="The list">
        <tbody>
          <tr>
            <td>Page {state.cursor ?? 'page-1'}</td>
          </tr>
        </tbody>
      </table>
      <CursorPager
        state={state}
        nextCursor={NEXT[state.cursor ?? '']}
        focusTarget={focus ? 'list' : undefined}
      />
    </>
  )
}

/**
 * A list that takes a moment to load each page, as a query does. With
 * `keep`, the page before stays on screen meanwhile, as with
 * placeholderData: keepPreviousData. Without it, a skeleton replaces
 * the table.
 */
function LoadingScreen({ keep = false }: { keep?: boolean }) {
  const state = useUrlState(filters)
  const [loaded, setLoaded] = useState(state.cursor)
  useEffect(() => {
    const timer = setTimeout(() => setLoaded(state.cursor), 60)
    return () => clearTimeout(timer)
  }, [state.cursor])
  const loading = loaded !== state.cursor
  const shown = loading && keep ? loaded : state.cursor
  return (
    <>
      {loading && !keep ? (
        <p>Loading</p>
      ) : (
        <table id="list" tabIndex={-1} aria-label="The list">
          <tbody>
            <tr>
              <td>Page {shown ?? 'page-1'}</td>
            </tr>
          </tbody>
        </table>
      )}
      <CursorPager
        state={state}
        nextCursor={
          loading ? (keep ? NEXT[loaded ?? ''] : undefined) : NEXT[shown ?? '']
        }
        loading={loading}
        focusTarget="list"
      />
    </>
  )
}

beforeEach(() => fakeBrowser.reset('/ops/outbox'))
afterEach(() => fakeBrowser.restore())

const next = () => screen.queryByRole('button', { name: 'Next' })
const first = () => screen.queryByRole('button', { name: 'First page' })

describe('CursorPager', () => {
  it('shows nothing for a list of one page', () => {
    render(
      <CursorPager
        state={{ cursor: null, setCursor: vi.fn() }}
        nextCursor={null}
      />
    )
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('offers Next on the first page, and no way back to it', () => {
    render(<Screen />)
    expect(screen.getByRole('navigation', { name: 'Pages' })).toBeVisible()
    expect(next()).toBeVisible()
    expect(first()).toBeNull()
  })

  it('keeps the cursor in the URL, and keeps the filters', async () => {
    fakeBrowser.reset('/ops/outbox', 'state=all')
    render(<Screen />)

    await userEvent.click(next()!)
    expect(fakeBrowser.search).toBe('state=all&cursor=page-2')
    expect(screen.getByText('Page page-2')).toBeVisible()

    await userEvent.click(next()!)
    expect(fakeBrowser.search).toBe('state=all&cursor=page-3')
  })

  it('takes away Next on the last page, and goes back to the first', async () => {
    fakeBrowser.reset('/ops/outbox', 'cursor=page-3')
    render(<Screen />)
    expect(next()).toBeNull()

    await userEvent.click(first()!)

    expect(fakeBrowser.search).toBe('')
    expect(first()).toBeNull()
  })

  it('goes back a page with Back in the browser', async () => {
    render(<Screen />)
    await userEvent.click(next()!)
    await userEvent.click(next()!)

    act(() => fakeBrowser.back())

    expect(screen.getByText('Page page-2')).toBeVisible()
  })

  it('moves focus to the new page, not the old one, when the table unmounts while it loads', async () => {
    // As in the app: the URL changes a moment after the click
    fakeBrowser.reset('/ops/outbox', '', { defer: true })
    render(<LoadingScreen />)

    await userEvent.click(next()!)
    // The old table goes, and the new page is not there yet
    await waitFor(() => expect(screen.queryByRole('table')).toBeNull())

    await waitFor(() =>
      expect(screen.getByRole('table', { name: 'The list' })).toHaveFocus()
    )
    expect(screen.getByText('Page page-2')).toBeVisible()
    expect(document.activeElement).not.toBe(document.body)
  })

  it('waits for the new page when the old one stays on screen while it loads', async () => {
    fakeBrowser.reset('/ops/outbox', '', { defer: true })
    render(<LoadingScreen keep />)

    await userEvent.click(next()!)
    await waitFor(() => expect(fakeBrowser.search).toBe('cursor=page-2'))
    // Still the first page, and focus is not given to it
    expect(screen.getByText('Page page-1')).toBeVisible()
    expect(screen.getByRole('table')).not.toHaveFocus()
    // Next waits too, so a second click cannot ask for the same page
    expect(next()).toHaveAttribute('aria-busy', 'true')

    await waitFor(() => expect(screen.getByText('Page page-2')).toBeVisible())
    await waitFor(() =>
      expect(screen.getByRole('table', { name: 'The list' })).toHaveFocus()
    )
  })

  it('moves focus to the list once the new page shows', async () => {
    fakeBrowser.reset('/ops/outbox', 'cursor=page-2')
    render(<Screen focus />)

    // The last page: the button that had focus goes away
    await userEvent.click(next()!)

    await waitFor(() =>
      expect(screen.getByRole('table', { name: 'The list' })).toHaveFocus()
    )
    expect(next()).toBeNull()
  })
})
