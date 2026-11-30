import 'server-only'

import { MOCK_ADAPTER } from '../kinds'
import { defineProvider } from '../registry'
import { createMockKyc, type MockKyc } from './mock'
import type { KycPort } from './port'

export * from './port'
export {
  MOCK_KYC_SESSION_MINUTES,
  mockCheckPath,
  type MockKyc,
  type MockKycCheck,
  type MockKycPick,
} from './mock'

// One mock for the port and for its sandbox page, so both read the
// same store. Built on first use, like every adapter.
let mock: MockKyc | undefined
const theMock = () => (mock ??= createMockKyc())

/**
 * The provider of identity checks. Callers ask it for the adapter and
 * call the port:
 *
 *   const session = await kycProvider.get().createSession({ ... })
 *
 * Only an outbox handler calls it, never a route (docs/providers).
 */
export const kycProvider = defineProvider<'kyc', KycPort>('kyc', {
  mock: theMock,
})

/**
 * The sandbox side of the mock, for its hosted check page, or null
 * when another adapter is selected: a real provider has a hosted page
 * of its own, and this app then has none.
 */
export function kycSandbox(
  selected: string = kycProvider.selected()
): MockKyc['sandbox'] | null {
  return selected === MOCK_ADAPTER ? theMock().sandbox : null
}
