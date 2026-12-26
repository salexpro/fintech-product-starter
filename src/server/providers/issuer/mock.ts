import 'server-only'

import { formatDecimal, parseDecimal } from '~domain/money/decimal'
import { CONVERSION_REASONS } from '~domain/conversions/conversion'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettlement, mockSettleSeconds } from '../mock/settle'
import { mockStore, type MockStoreOptions } from '../mock/store'
import { issuerOutcomes } from './outcomes'
import type { IssuerPort, IssuerRequest, IssuerRequestStatus } from './port'

/** What the mock issuer remembers of a request. Plain JSON. */
export interface MockIssuerRequest {
  conversionId: string
  operation: 'mint' | 'burn'
  /** Dollars, as a decimal string with two decimals. */
  usdAmount: string
  submittedAt: string
}

export interface MockIssuerOptions {
  store?: MockStoreOptions
  /** Seconds the chain takes to confirm. MOCK_SETTLE_SECONDS by default. */
  delaySeconds?: () => number
}

/**
 * Where a mock request stands at `now`. Pure: the record, the clock and
 * the delay decide it. It is pending until the delay has passed, and
 * then confirmed, or failed for the magic amount that says so.
 */
export function mockIssuerStatusAt(
  ref: string,
  data: MockIssuerRequest,
  now: Date,
  delaySeconds: number
): IssuerRequestStatus {
  const { settled } = mockSettlement({
    submittedAt: new Date(data.submittedAt),
    now,
    delaySeconds,
  })
  if (!settled) return { ref, status: 'pending', reason: null }
  return issuerOutcomes.outcomeOf(parseDecimal(data.usdAmount, 2)) ===
    'chain_failed'
    ? { ref, status: 'failed', reason: CONVERSION_REASONS.chain_failed }
    : { ref, status: 'confirmed', reason: null }
}

/**
 * An issuer that runs inside the app. It keeps what it was asked in the
 * mock store, confirms after the mock delay, and takes two magic
 * amounts (see outcomes.ts).
 */
export function createMockIssuer(options: MockIssuerOptions = {}): IssuerPort {
  const requests = mockStore<MockIssuerRequest>('issuer', options.store)
  const delaySeconds = options.delaySeconds ?? mockSettleSeconds

  const submit =
    (operation: 'mint' | 'burn') =>
    async (input: IssuerRequest): Promise<{ ref: string }> => {
      if (input.usdAmount <= 0n) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'issuer',
          message: 'An amount is more than zero',
        })
      }
      if (issuerOutcomes.outcomeOf(input.usdAmount) === 'rejected') {
        throw new ProviderError({
          code: CONVERSION_REASONS.issuer_rejected,
          retryable: false,
          provider: 'issuer',
          message: `The mock issuer refuses this ${operation}`,
        })
      }
      // A repeated call under the same key gets the first request back
      const record = await requests.create({
        reference: `mock_iss_${crypto.randomUUID()}`,
        idempotencyKey: input.key,
        data: {
          conversionId: input.conversionId,
          operation,
          usdAmount: formatDecimal(input.usdAmount, 2),
          submittedAt: input.now.toISOString(),
        },
      })
      return { ref: record.reference }
    }

  return {
    mint: submit('mint'),
    burn: submit('burn'),
    async status(ref, now) {
      const record = await requests.get(ref)
      if (!record) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'issuer',
          message: `The issuer has no request ${ref}`,
        })
      }
      return mockIssuerStatusAt(ref, record.data, now, delaySeconds())
    },
    async find(key, now) {
      const record = await requests.find(key)
      return (
        record &&
        mockIssuerStatusAt(record.reference, record.data, now, delaySeconds())
      )
    },
  }
}
