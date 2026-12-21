import 'server-only'

import { formatDecimal } from '~domain/money/decimal'
import { getAsset } from '~domain/money/assets'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import {
  defineMagicAmounts,
  mockSettleSeconds,
  mockSettlementAt,
  mockStore,
  type MockStoreOptions,
} from '../mock'
import type {
  RailsAccepted,
  RailsPort,
  RailsSubmitInput,
  RailsTransfer,
} from './port'

/**
 * The rare cases of a bank transfer, by the cents of the amount. They
 * hold for a deposit and for a payout alike. Any other amount settles
 * after the mock delay.
 *
 * docs/providers/rails.md prints this table, and a test keeps the two
 * in step. Cents ending in 66 are left to screening.
 */
export const railsOutcomes = defineMagicAmounts([
  {
    endsWith: '13',
    outcome: 'returned',
    description:
      'The bank sends the transfer back at the moment it would have settled',
  },
  {
    endsWith: '14',
    outcome: 'returned_late',
    description:
      'The transfer settles, and the bank sends it back some time after',
  },
  {
    endsWith: '15',
    outcome: 'rejected',
    description:
      'The provider refuses the transfer for good when it is handed over',
  },
  {
    endsWith: '16',
    outcome: 'down_twice',
    description:
      'The provider is down for the first two tries of the hand-over and takes the third',
  },
  {
    endsWith: '17',
    outcome: 'down',
    description: 'The provider is down for every try of the hand-over',
  },
])

export type RailsOutcome = (typeof railsOutcomes.rules)[number]['outcome']

/** The reason code the mock gives for a transfer a bank sent back. */
export const MOCK_RAILS_RETURN_REASON = 'RETURNED_BY_BANK'

/**
 * The longest a late return comes after the settlement, in seconds. It
 * comes one more mock delay later, up to this, so that a long delay
 * does not put it past the end of the window the app watches with the
 * mock bank (DEMO_BANK_RETURN_WINDOW_HOURS).
 */
export const MOCK_RAILS_LATE_RETURN_MAX_SECONDS = 60

/** What the mock keeps about a transfer it took. Plain JSON. */
export interface MockRailsTransfer {
  direction: 'deposit' | 'payout'
  transferId: string
  asset: string
  /** A decimal string, as every amount in a mock record. */
  amount: string
  fundingSourceId: string
  /** An ISO time. */
  submittedAt: string
  outcome: RailsOutcome | null
  /** When the mock first said `settled`, for a transfer it returns late. */
  settledReportedAt?: string
}

/** How often a hand-over was tried under one key, for the outage cases. */
interface MockRailsTries {
  tries: number
}

/** Where the late return stands of a transfer first reported settled then. */
export const mockLateReturn = (settledReportedAt: Date, now: Date) =>
  mockSettlementAt(
    settledReportedAt,
    now,
    Math.min(mockSettleSeconds(), MOCK_RAILS_LATE_RETURN_MAX_SECONDS)
  )

const unavailable = () =>
  new ProviderError({
    code: PROVIDER_ERROR_CODES.unavailable,
    retryable: true,
    provider: 'rails',
    message: 'The mock bank is down',
  })

/**
 * A bank that runs inside the app. It takes a transfer, remembers it
 * in the mock store and works out where it stands from the clock it is
 * handed: pending until the mock delay has passed, then settled.
 * Nothing sleeps and nothing is random, so a test moves its clock and
 * a demo can be repeated.
 */
export function createMockRails(options: MockStoreOptions = {}): RailsPort {
  const transfers = mockStore<MockRailsTransfer>('rails', options)
  const tries = mockStore<MockRailsTries>('rails', options)

  /** Counts this try of a hand-over and says how many there have been. */
  async function countTry(key: string): Promise<number> {
    const record = await tries.create({
      reference: `mock_rails_tries_${key}`,
      idempotencyKey: `tries:${key}`,
      data: { tries: 1 },
    })
    if (!record.replayed) return 1
    const next = record.data.tries + 1
    await tries.update(record.reference, { tries: next })
    return next
  }

  async function submit(
    direction: MockRailsTransfer['direction'],
    input: RailsSubmitInput
  ): Promise<RailsAccepted> {
    const outcome = railsOutcomes.outcomeOf(input.amount)

    if (outcome === 'down') throw unavailable()
    if (outcome === 'down_twice' && (await countTry(input.key)) <= 2) {
      throw unavailable()
    }
    if (outcome === 'rejected') {
      throw new ProviderError({
        code: PROVIDER_ERROR_CODES.rejected,
        retryable: false,
        provider: 'rails',
        message: 'The mock bank refused the transfer',
      })
    }

    // A second call under the same key stores nothing and gets the
    // first record back, as a bank answers a repeated instruction
    const record = await transfers.create({
      reference: `mock_rails_${input.key}`,
      idempotencyKey: input.key,
      data: {
        direction,
        transferId: input.transferId,
        asset: input.asset,
        amount: formatDecimal(input.amount, getAsset(input.asset).scale),
        fundingSourceId: input.fundingSourceId,
        submittedAt: input.now.toISOString(),
        outcome,
      },
    })
    return { reference: record.reference }
  }

  return {
    submitDeposit: (input) => submit('deposit', input),
    submitPayout: (input) => submit('payout', input),

    async getTransfer(reference, now): Promise<RailsTransfer> {
      const record = await transfers.get(reference)
      if (!record) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'rails',
          message: 'The mock bank has no transfer with this reference',
        })
      }
      const { data } = record
      const returned: RailsTransfer = {
        reference,
        status: 'returned',
        reason: MOCK_RAILS_RETURN_REASON,
      }

      if (!mockSettlementAt(new Date(data.submittedAt), now).settled) {
        return { reference, status: 'pending' }
      }
      if (data.outcome === 'returned') return returned
      if (data.outcome === 'returned_late') {
        // The app has to see the settlement before it sees the return,
        // however often it asks. So the return is counted from the
        // first answer that said `settled`.
        if (data.settledReportedAt === undefined) {
          await transfers.update(reference, {
            settledReportedAt: now.toISOString(),
          })
          return { reference, status: 'settled' }
        }
        const late = mockLateReturn(new Date(data.settledReportedAt), now)
        if (late.settled) return returned
      }
      return { reference, status: 'settled' }
    },
  }
}
