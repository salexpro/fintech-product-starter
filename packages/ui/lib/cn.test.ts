import { describe, expect, it } from 'vitest'

import { cn } from './cn'

describe('cn', () => {
  it('keeps a type size next to a text colour', () => {
    expect(cn('text-h1', 'text-fg')).toBe('text-h1 text-fg')
  })

  it('lets a later type size replace an earlier one', () => {
    expect(cn('text-body', 'text-caption')).toBe('text-caption')
  })

  it('resolves the custom radius and shadow scales', () => {
    expect(cn('rounded-control', 'rounded-pill')).toBe('rounded-pill')
    expect(cn('shadow-card', 'shadow-overlay')).toBe('shadow-overlay')
  })

  it('drops falsy values', () => {
    const hidden = false as boolean
    expect(cn('a', hidden && 'b', undefined, 'c')).toBe('a c')
  })
})
