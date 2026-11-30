import 'server-only'

import { defineProvider } from '../registry'
import { createMockIssuer } from './mock'
import type { IssuerPort } from './port'

export * from './port'
export { issuerOutcomes } from './outcomes'
export { createMockIssuer, mockIssuerStatusAt } from './mock'
export type { MockIssuerOptions, MockIssuerRequest } from './mock'

/** Minting and burning ACUSD. The mock issuer unless told otherwise. */
export const issuerProvider = defineProvider<'issuer', IssuerPort>('issuer', {
  mock: () => createMockIssuer(),
})
