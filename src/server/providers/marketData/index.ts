import 'server-only'

import { defineProvider } from '../registry'
import { createMockMarketData } from './mock'
import type { MarketDataPort } from './port'

export type { MarketDataPort } from './port'
export { createMockMarketData } from './mock'

/** Prices for the instruments. The simulated walk unless told otherwise. */
export const marketDataProvider = defineProvider<'marketData', MarketDataPort>(
  'marketData',
  { mock: () => createMockMarketData() }
)
