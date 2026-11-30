import 'server-only'

import { defineProvider } from '../registry'
import { createMockBroker } from './mock'
import type { BrokerPort } from './port'

export * from './port'
export { brokerOutcomes } from './outcomes'
export { createMockBroker, mockBrokerOrderAt } from './mock'
export type { MockBrokerOptions, MockBrokerOrder } from './mock'

/** Orders for shares. The mock broker unless told otherwise. */
export const brokerProvider = defineProvider<'broker', BrokerPort>('broker', {
  mock: () => createMockBroker(),
})
