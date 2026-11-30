import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestDb, type TestDb } from '~test/setup/test-db'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettleSeconds } from '../mock'
import { createMockRails } from './mock'
import type { RailsPort, RailsSubmitInput } from './port'

let t: TestDb
let rails: RailsPort

beforeAll(async () => {
  t = await createTestDb({ poolMax: 10 })
  rails = createMockRails({ db: () => t.db })
})

afterAll(() => t.close())

const start = new Date('2026-03-01T10:00:00.000Z')
const later = (seconds: number, from = start) =>
  new Date(from.getTime() + seconds * 1000)
const delay = () => mockSettleSeconds()

let counter = 0
/** A hand-over under a key of its own. */
const input = (amount: bigint): RailsSubmitInput => {
  counter += 1
  return {
    key: `test-key-${counter}-${Date.now()}`,
    transferId: crypto.randomUUID(),
    asset: 'USD',
    amount,
    fundingSourceId: 'fs_demo_checking',
    now: start,
  }
}

/** The ProviderError a call threw. */
async function failureOf(attempt: Promise<unknown>): Promise<ProviderError> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError)
    return error as ProviderError
  }
  throw new Error('Expected the call to fail')
}

describe('the mock rails', () => {
  it('keeps a transfer pending until the mock delay has passed, then settles it', async () => {
    const { reference } = await rails.submitDeposit(input(120_50n))

    expect(await rails.getTransfer(reference, start)).toEqual({
      reference,
      status: delay() === 0 ? 'settled' : 'pending',
    })
    expect(await rails.getTransfer(reference, later(delay()))).toEqual({
      reference,
      status: 'settled',
    })
  })

  it('answers a repeated hand-over under one key with the first reference', async () => {
    const call = input(75_00n)
    const first = await rails.submitPayout(call)
    const again = await rails.submitPayout({ ...call, now: later(60) })
    expect(again).toEqual(first)
  })

  it('sends back an amount ending in 13 at the moment it would settle', async () => {
    const { reference } = await rails.submitDeposit(input(50_13n))
    expect(await rails.getTransfer(reference, later(delay()))).toEqual({
      reference,
      status: 'returned',
      reason: 'RETURNED_BY_BANK',
    })
  })

  it('settles an amount ending in 14, then sends it back a while later', async () => {
    const { reference } = await rails.submitDeposit(input(50_14n))
    const settledAt = later(delay())

    expect((await rails.getTransfer(reference, settledAt)).status).toBe(
      'settled'
    )
    // Asked again at once, it has not come back yet unless there is no delay
    const atOnce = await rails.getTransfer(reference, settledAt)
    expect(atOnce.status).toBe(delay() === 0 ? 'returned' : 'settled')
    expect(
      (await rails.getTransfer(reference, later(60, settledAt))).status
    ).toBe('returned')
  })

  it('refuses an amount ending in 15 for good', async () => {
    const error = await failureOf(rails.submitDeposit(input(50_15n)))
    expect(error).toMatchObject({
      code: PROVIDER_ERROR_CODES.rejected,
      retryable: false,
      provider: 'rails',
    })
  })

  it('is down twice for an amount ending in 16, and takes the third try', async () => {
    const call = input(50_16n)
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const error = await failureOf(rails.submitPayout(call))
      expect(error).toMatchObject({
        code: PROVIDER_ERROR_CODES.unavailable,
        retryable: true,
      })
    }
    const { reference } = await rails.submitPayout(call)
    expect((await rails.getTransfer(reference, later(delay()))).status).toBe(
      'settled'
    )
    // A fourth call under the key is the same instruction again
    expect(await rails.submitPayout(call)).toEqual({ reference })
  })

  it('counts the outage of an amount ending in 16 per key', async () => {
    await failureOf(rails.submitDeposit(input(10_16n)))
    // Another transfer with the same ending starts its own count
    const error = await failureOf(rails.submitDeposit(input(10_16n)))
    expect(error.retryable).toBe(true)
  })

  it('stays down for an amount ending in 17', async () => {
    const call = input(50_17n)
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(await failureOf(rails.submitDeposit(call))).toMatchObject({
        code: PROVIDER_ERROR_CODES.unavailable,
        retryable: true,
      })
    }
  })

  it('cannot say where a transfer it never took stands', async () => {
    const error = await failureOf(
      rails.getTransfer('mock_rails_nothing', start)
    )
    expect(error).toMatchObject({
      code: PROVIDER_ERROR_CODES.invalid_request,
      retryable: false,
    })
  })
})
