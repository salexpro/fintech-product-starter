import 'server-only'

import { serverEnv } from '~server/env'

/**
 * Time in a mock provider. A real bank, chain or broker takes a while
 * to finish what it was asked. A mock says "this settles N seconds
 * after it was submitted" and works the answer out from two times: when
 * the thing was submitted, which the flow stored, and now, which the
 * caller passes in.
 *
 * Nothing sleeps and nothing is scheduled. Asked twice with the same
 * times, a mock answers the same, so a test moves its clock forward
 * and a status poll in the demo sees the change on its own.
 */
export interface MockSettlement {
  /** Whether the delay has passed at `now`. */
  settled: boolean
  /** The moment it settles. */
  settlesAt: Date
  /** Milliseconds from `now` until then. Zero once settled. */
  remainingMs: number
}

export interface MockSettlementInput {
  /** When the thing was handed to the provider. */
  submittedAt: Date
  /** The reading of the clock to answer for. */
  now: Date
  /** Seconds from submission to settlement. Zero settles at once. */
  delaySeconds: number
}

/** Where a submitted thing stands at `now`. Pure. */
export function mockSettlement(input: MockSettlementInput): MockSettlement {
  const { submittedAt, now, delaySeconds } = input
  if (!Number.isInteger(delaySeconds) || delaySeconds < 0) {
    throw new RangeError('The delay is a whole number of seconds, zero or more')
  }
  const submitted = submittedAt.getTime()
  const current = now.getTime()
  if (Number.isNaN(submitted) || Number.isNaN(current)) {
    throw new RangeError('A mock settlement needs two valid times')
  }
  const settlesAt = submitted + delaySeconds * 1000
  return {
    settled: current >= settlesAt,
    settlesAt: new Date(settlesAt),
    remainingMs: Math.max(0, settlesAt - current),
  }
}

/** The delay every mock uses, from MOCK_SETTLE_SECONDS. 20 by default. */
export function mockSettleSeconds(): number {
  return serverEnv().MOCK_SETTLE_SECONDS
}

/**
 * mockSettlement with the configured delay. What a mock adapter calls
 * when it is asked for the status of something it accepted earlier.
 */
export function mockSettlementAt(
  submittedAt: Date,
  now: Date,
  delaySeconds: number = mockSettleSeconds()
): MockSettlement {
  return mockSettlement({ submittedAt, now, delaySeconds })
}
