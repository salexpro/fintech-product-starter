import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetOldPages, knowTab } from '~lib/after-write'

import { useEndsHere } from './use-ends-here'

const dropPages = vi.fn()
let done: () => void
beforeEach(() => {
  forgetOldPages()
  dropPages.mockClear()
  done = knowTab({ dropPages, markOld: vi.fn(), askAgain: vi.fn() })
})
afterEach(() => done())

const watch = (first: boolean | undefined) =>
  renderHook(({ ended }) => useEndsHere(ended), {
    initialProps: { ended: first },
  })

/** Whether the next page would be read again. */
function dropsOldPages() {
  dropPages.mockClear()
  forgetOldPages()
  return dropPages.mock.calls.length === 1
}

describe('useEndsHere', () => {
  it('drops the pages from before once it ends on screen, and only once', () => {
    const { rerender } = watch(undefined)
    rerender({ ended: false })
    expect(dropsOldPages()).toBe(false)
    rerender({ ended: true })
    expect(dropsOldPages()).toBe(true)
    rerender({ ended: true })
    expect(dropsOldPages()).toBe(false)
  })

  it('keeps them for one that had ended before, also when it still had to load', () => {
    watch(true)
    expect(dropsOldPages()).toBe(false)
    const { rerender } = watch(undefined)
    rerender({ ended: true })
    expect(dropsOldPages()).toBe(false)
  })
})
