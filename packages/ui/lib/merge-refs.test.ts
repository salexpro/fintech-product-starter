import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { mergeRefs } from './merge-refs'

describe('mergeRefs', () => {
  it('fills object refs and calls function refs', () => {
    const objectRef = createRef<string>()
    const functionRef = vi.fn()

    mergeRefs(objectRef, functionRef)('node')

    expect(objectRef.current).toBe('node')
    expect(functionRef).toHaveBeenCalledWith('node')
  })

  it('clears every ref on cleanup', () => {
    const objectRef = createRef<string>()
    const functionRef = vi.fn()

    const cleanup = mergeRefs(objectRef, functionRef)('node')
    if (typeof cleanup === 'function') cleanup()

    expect(objectRef.current).toBeNull()
    expect(functionRef).toHaveBeenLastCalledWith(null)
  })

  it('runs the cleanup a function ref returns instead of calling it with null', () => {
    const cleanupOfRef = vi.fn()
    const functionRef = vi.fn(() => cleanupOfRef)

    const cleanup = mergeRefs<string>(functionRef)('node')
    if (typeof cleanup === 'function') cleanup()

    expect(cleanupOfRef).toHaveBeenCalledOnce()
    expect(functionRef).toHaveBeenCalledTimes(1)
  })

  it('skips missing refs', () => {
    expect(() => mergeRefs<string>(undefined, null)('node')).not.toThrow()
  })
})
