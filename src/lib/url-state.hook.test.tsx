import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { fakeBrowser } from '~test/support/fake-navigation'

import { defineUrlState, useUrlState } from './url-state'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

const filters = defineUrlState({
  state: z.enum(['parked', 'failed', 'all']).default('parked'),
  reference: z.string().trim().max(40).default(''),
})

const pushState = () => vi.mocked(window.history.pushState)

beforeEach(() => fakeBrowser.reset('/ops/transfers'))
afterEach(() => fakeBrowser.restore())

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

    expect(pushState()).toHaveBeenCalledWith(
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

    act(() => fakeBrowser.back())
    expect(result.current.values.state).toBe('failed')
    expect(result.current.cursor).toBe('page-2')

    act(() => fakeBrowser.back())
    expect(result.current.cursor).toBeNull()

    act(() => fakeBrowser.back())
    expect(result.current.values.state).toBe('parked')

    act(() => fakeBrowser.forward())
    expect(result.current.values.state).toBe('failed')
  })

  it('adds one entry for the same change made twice before the screen moves on', async () => {
    // Tabs choose on the press and again on the focus that follows. The
    // router shows the URL a moment later, so the second call still
    // sees the screen as it was before the first
    fakeBrowser.reset('/ops/transfers', '', { defer: true })
    const { result } = renderHook(() => useUrlState(filters))

    act(() => {
      result.current.set({ state: 'failed' })
      result.current.set({ state: 'failed' })
    })
    await waitFor(() => expect(result.current.values.state).toBe('failed'))

    expect(fakeBrowser.length).toBe(2)
    act(() => fakeBrowser.back())
    expect(result.current.values.state).toBe('parked')
  })

  it('keeps both of two changes made before the screen moves on', async () => {
    fakeBrowser.reset('/ops/transfers', '', { defer: true })
    const { result } = renderHook(() => useUrlState(filters))

    act(() => {
      result.current.set({ state: 'all' })
      result.current.set({ reference: 'ref-4' })
    })

    await waitFor(() =>
      expect(result.current.values).toEqual({
        state: 'all',
        reference: 'ref-4',
      })
    )
    expect(fakeBrowser.search).toBe('state=all&reference=ref-4')
  })

  it('adds no entry for a change that changes nothing', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.set({ state: 'parked' }))
    act(() => result.current.setCursor(null))
    expect(pushState()).not.toHaveBeenCalled()
    expect(fakeBrowser.length).toBe(1)
  })

  it('goes back to the defaults on the first page', () => {
    const { result } = renderHook(() => useUrlState(filters))
    act(() => result.current.set({ state: 'all', reference: 'ref-1' }))
    act(() => result.current.setCursor('page-3'))

    act(() => result.current.reset())

    expect(pushState()).toHaveBeenLastCalledWith(null, '', '/ops/transfers')
    expect(result.current.values).toEqual(filters.defaults)
    expect(result.current.cursor).toBeNull()
  })

  it('reads a bad value in the URL as its default', () => {
    act(() => fakeBrowser.push('/ops/transfers?state=gone&reference=ref-2'))
    const { result } = renderHook(() => useUrlState(filters))
    expect(result.current.values).toEqual({
      state: 'parked',
      reference: 'ref-2',
    })
  })
})
