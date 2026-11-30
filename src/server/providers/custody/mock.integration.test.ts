import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestDb, type TestDb } from '~test/setup/test-db'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettleSeconds } from '../mock'
import { createMockCustody } from './mock'
import type { CustodyPort, CustodySendInput } from './port'

let t: TestDb
let custody: CustodyPort

beforeAll(async () => {
  t = await createTestDb({ poolMax: 10 })
  custody = createMockCustody({ db: () => t.db })
})

afterAll(() => t.close())

const start = new Date('2026-03-01T10:00:00.000Z')
const afterDelay = () => new Date(start.getTime() + mockSettleSeconds() * 1000)
const address = `0x${'cd34'.repeat(10)}`

let counter = 0
const input = (amount: bigint): CustodySendInput => {
  counter += 1
  return {
    key: `custody-test-${counter}-${Date.now()}`,
    transferId: crypto.randomUUID(),
    asset: 'ACUSD',
    amount,
    address,
    now: start,
  }
}

async function failureOf(attempt: Promise<unknown>): Promise<ProviderError> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError)
    return error as ProviderError
  }
  throw new Error('Expected the call to fail')
}

describe('the mock custodian', () => {
  it('gives a send a network id, and confirms it after the mock delay', async () => {
    const { reference } = await custody.send(input(25_000000n))
    expect(reference).toMatch(/^0x[0-9a-f]{64}$/)
    if (mockSettleSeconds() > 0) {
      expect((await custody.getSend(reference, start)).status).toBe('pending')
    }
    expect(await custody.getSend(reference, afterDelay())).toEqual({
      reference,
      status: 'confirmed',
    })
  })

  it('answers a repeated send under one key with the first one', async () => {
    const call = input(10_000000n)
    expect(await custody.send(call)).toEqual(await custody.send(call))
  })

  it('fails a send ending in .13 on the network, after the delay', async () => {
    const { reference } = await custody.send(input(25_130000n))
    expect(await custody.getSend(reference, afterDelay())).toEqual({
      reference,
      status: 'failed',
      reason: 'SEND_FAILED_ON_NETWORK',
    })
  })

  it('refuses a send ending in .15 for good, and is down for one ending in .17', async () => {
    expect(await failureOf(custody.send(input(25_150000n)))).toMatchObject({
      code: PROVIDER_ERROR_CODES.rejected,
      retryable: false,
    })
    expect(await failureOf(custody.send(input(25_170000n)))).toMatchObject({
      code: PROVIDER_ERROR_CODES.unavailable,
      retryable: true,
    })
  })
})
