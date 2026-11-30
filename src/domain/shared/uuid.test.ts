import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { isUuid } from './uuid'

describe('isUuid', () => {
  it.each([
    '00000000-0000-4000-8000-000000000000',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11',
  ])('accepts %s', (value) => {
    expect(isUuid(value)).toBe(true)
  })

  it.each([
    '',
    'not-a-uuid',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a111',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1g',
    ' a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11\n',
    '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}',
    "'; drop table customers; --",
    42,
    null,
    undefined,
  ])('refuses %j', (value) => {
    expect(isUuid(value)).toBe(false)
  })

  it('accepts every UUID', () => {
    fc.assert(fc.property(fc.uuid(), (value) => isUuid(value)))
  })
})
