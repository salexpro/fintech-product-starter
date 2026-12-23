import { expect, it } from 'vitest'

import * as templates from '~domain/ledger/templates'

import { lockedFor } from './release'

const kinds = Object.values(templates).flatMap((value) =>
  typeof value === 'function' && 'kind' in value ? [value.kind] : []
)

// One that is forgotten would never be given back
it('knows every template that locks money for a request, and no other', () => {
  const locks = kinds.filter((kind) => lockedFor(kind, 'id'))
  expect(locks).toEqual(kinds.filter((kind) => kind.endsWith('.locked')))
  expect(locks).toHaveLength(5)
  expect(lockedFor('trade.sell.locked', 'id')).toEqual({
    type: 'order',
    id: 'id',
  })
  expect(lockedFor('trade.sell.locked.reverted', 'id')).toBeNull()
})
