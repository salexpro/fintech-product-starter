import { act, render, screen, waitFor } from '@testing-library/react'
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
