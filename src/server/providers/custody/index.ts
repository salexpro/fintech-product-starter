import 'server-only'

import { defineProvider } from '../registry'
import { createMockCustody } from './mock'
import type { CustodyPort } from './port'

export * from './port'
export { custodyOutcomes, MOCK_CUSTODY_FAILURE_REASON } from './mock'

/**
 * Sending ACUSD to an address outside the platform. `CUSTODY_PROVIDER`
 * picks the adapter, and the mock is the default
 * (docs/providers/custody.md).
 */
export const custodyProvider = defineProvider<'custody', CustodyPort>(
  'custody',
  { mock: () => createMockCustody() }
)
