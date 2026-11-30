import 'server-only'

import { createHash } from 'node:crypto'

import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import {
  defineMagicAmounts,
  mockSettlementAt,
  mockStore,
  type MockStoreOptions,
} from '../mock'
import type { CustodyPort, CustodySend, CustodySendInput } from './port'

/**
 * The rare cases of a send, by the last digits of the amount in minor
 * units of ACUSD, six decimals: `130000` is an amount that ends in .13.
 * Any other amount is confirmed after the mock delay.
 *
 * docs/providers/custody.md prints this table, and a test keeps the two
 * in step. Endings of .66 are left to screening.
 */
export const custodyOutcomes = defineMagicAmounts([
  {
    endsWith: '130000',
    outcome: 'failed',
    description:
      'The send is taken, then fails on the network at the moment it would have been confirmed',
  },
  {
    endsWith: '150000',
    outcome: 'rejected',
    description:
      'The custodian refuses the send for good when it is handed over',
  },
  {
    endsWith: '170000',
    outcome: 'down',
    description: 'The custodian is down for every try of the hand-over',
  },
])

export type CustodyOutcome = (typeof custodyOutcomes.rules)[number]['outcome']

/** The reason code the mock gives for a send that failed on the network. */
export const MOCK_CUSTODY_FAILURE_REASON = 'SEND_FAILED_ON_NETWORK'

/** What the mock keeps about a send. Plain JSON. */
interface MockCustodySend {
  transferId: string
  asset: string
  /** A decimal string, as every amount in a mock record. */
  amount: string
  address: string
  /** An ISO time. */
  submittedAt: string
  outcome: CustodyOutcome | null
}

/** A made-up id of a send on the network: 0x and 64 hex characters. */
const sendIdFor = (key: string) =>
  `0x${createHash('sha256').update(`mock-custody:${key}`).digest('hex')}`

/**
 * A custodian that runs inside the app. It takes a send, remembers it
 * in the mock store, and confirms it once the mock delay has passed,
 * worked out from the clock it is handed. Nothing sleeps and nothing
 * is random.
 */
export function createMockCustody(options: MockStoreOptions = {}): CustodyPort {
  const sends = mockStore<MockCustodySend>('custody', options)

  return {
    async send(input: CustodySendInput) {
      const outcome = custodyOutcomes.outcomeOf(input.amount)
      if (outcome === 'down') {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.unavailable,
          retryable: true,
          provider: 'custody',
          message: 'The mock custodian is down',
        })
      }
      if (outcome === 'rejected') {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.rejected,
          retryable: false,
          provider: 'custody',
          message: 'The mock custodian refused the send',
        })
      }
      // A second call under the same key sends nothing and gets the
      // first send back
      const record = await sends.create({
        reference: sendIdFor(input.key),
        idempotencyKey: input.key,
        data: {
          transferId: input.transferId,
          asset: input.asset,
          amount: formatDecimal(input.amount, getAsset(input.asset).scale),
          address: input.address,
          submittedAt: input.now.toISOString(),
          outcome,
        },
      })
      return { reference: record.reference }
    },

    async getSend(reference, now): Promise<CustodySend> {
      const record = await sends.get(reference)
      if (!record) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'custody',
          message: 'The mock custodian has no send with this reference',
        })
      }
      if (!mockSettlementAt(new Date(record.data.submittedAt), now).settled) {
        return { reference, status: 'pending' }
      }
      return record.data.outcome === 'failed'
        ? { reference, status: 'failed', reason: MOCK_CUSTODY_FAILURE_REASON }
        : { reference, status: 'confirmed' }
    },
  }
}
