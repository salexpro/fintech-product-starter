import 'server-only'

import { defineProvider } from '../registry'
import { createMockTravelRule } from './mock'
import type { TravelRulePort } from './port'

export * from './port'

/**
 * Travel Rule messages to the provider that receives a send.
 * `TRAVEL_RULE_PROVIDER` picks the adapter, and the mock is the default
 * (docs/providers/travel-rule.md).
 */
export const travelRuleProvider = defineProvider<'travelRule', TravelRulePort>(
  'travelRule',
  { mock: () => createMockTravelRule() }
)
