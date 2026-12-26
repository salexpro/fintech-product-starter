import 'server-only'

import { defineProvider } from '../registry'
import { createMockKyb } from './mock'
import type { KybPort } from './port'

export * from './port'

/**
 * The provider of business checks. Only an outbox handler calls it,
 * never a route (docs/providers).
 */
export const kybProvider = defineProvider<'kyb', KybPort>('kyb', {
  mock: () => createMockKyb(),
})
