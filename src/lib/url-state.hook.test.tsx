import { act, renderHook } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { defineUrlState, useUrlState } from './url-state'

// A small stand-in for the browser's history and the Next.js router:
// entries of search strings, a position, and the search parameters of
// the entry shown. Next.js follows pushState and popstate the same way.
const browser = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let entries = ['']
  let index = 0
  let shown = new URLSearchParams('')
  const show = () => {
    shown = new URLSearchParams(entries[index])
    for (const listener of listeners) listener()
  }
  return {
    reset() {
      entries = ['']
      index = 0
      show()
    },
    push(url: string) {
      entries = [
        ...entries.slice(0, index + 1),
        new URL(url, 'http://x').search,
      ]
      index += 1
      show()
    },
    back() {
      index = Math.max(0, index - 1)
      show()
    },
    forward() {
      index = Math.min(entries.length - 1, index + 1)
      show()
    },
    get length() {
      return entries.length
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    params: () => shown,
  }
})

vi.mock('next/navigation', () => ({
  usePathname: () => '/ops/transfers',
  useSearchParams: () =>
    useSyncExternalStore(browser.subscribe, browser.params, browser.params),
}))

const filters = defineUrlState({
  state: z.enum(['parked', 'failed', 'all']).default('parked'),
  reference: z.string().trim().max(40).default(''),
})

let pushState: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  browser.reset()
  pushState = vi
    .spyOn(window.history, 'pushState')
    .mockImplementation((_data, _unused, url) => browser.push(String(url)))
})

afterEach(() => {
  pushState.mockRestore()
})

describe('useUrlState', () => {
  it('starts at the defaults, with no cursor', () => {
    const { result } = renderHook(() => useUrlState(filters))
    expect(result.current.values).toEqual({ state: 'parked', reference: '' })
    expect(result.current.cursor).toBeNull()
    expect(result.current.filtered).toBe(false)
  })

  it('writes a change as a new history entry, on the same path', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.set({ state: 'failed' }))

    expect(pushState).toHaveBeenCalledWith(
      null,
      '',
      '/ops/transfers?state=failed'
    )
    expect(result.current.values.state).toBe('failed')
    expect(result.current.filtered).toBe(true)
  })

  it('drops the cursor when a filter changes', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.setCursor('page-2'))
    expect(result.current.cursor).toBe('page-2')

    act(() => result.current.set({ reference: 'ref-9' }))
    expect(result.current.cursor).toBeNull()
    expect(result.current.values.reference).toBe('ref-9')
  })

  it('steps through the filters with Back and Forward', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.set({ state: 'failed' }))
    act(() => result.current.setCursor('page-2'))
    act(() => result.current.set({ state: 'all' }))

    act(() => browser.back())
    expect(result.current.values.state).toBe('failed')
    expect(result.current.cursor).toBe('page-2')

    act(() => browser.back())
    expect(result.current.cursor).toBeNull()

    act(() => browser.back())
    expect(result.current.values.state).toBe('parked')

    act(() => browser.forward())
    expect(result.current.values.state).toBe('failed')
  })

  it('adds no entry for a change that changes nothing', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.set({ state: 'parked' }))
    act(() => result.current.setCursor(null))
    expect(pushState).not.toHaveBeenCalled()
    expect(browser.length).toBe(1)
  })

  it('goes back to the defaults on the first page', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.set({ state: 'all', reference: 'ref-1' }))
    act(() => result.current.setCursor('page-3'))

    act(() => result.current.reset())

    expect(pushState).toHaveBeenLastCalledWith(null, '', '/ops/transfers')
    expect(result.current.values).toEqual(filters.defaults)
    expect(result.current.cursor).toBeNull()
  })

  it('reads a bad value in the URL as its default', () => {
    act(() => browser.push('/ops/transfers?state=gone&reference=ref-2'))
    const { result } = renderHook(() => useUrlState(filters))
    expect(result.current.values).toEqual({
      state: 'parked',
      reference: 'ref-2',
    })
  })
})
