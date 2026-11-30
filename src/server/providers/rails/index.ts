import 'server-only'

import { defineProvider } from '../registry'
import { createMockRails } from './mock'
import type { RailsPort } from './port'

export * from './port'
export { MOCK_RAILS_RETURN_REASON, railsOutcomes } from './mock'

/**
 * Bank transfers in and out. `RAILS_PROVIDER` picks the adapter, and
 * the mock is the default (docs/providers/rails.md).
 */
export const railsProvider = defineProvider<'rails', RailsPort>('rails', {
  mock: () => createMockRails(),
})
