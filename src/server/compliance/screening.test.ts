import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ScreeningError,
  type ScreeningDecision,
  type ScreeningRequest,
} from '~domain/compliance/screening'
import type { Tx } from '~server/db/client'

import {
  overrideScreening,
  screen,
  type ScreeningCheck,
  type ScreeningContext,
} from './screening'

// No database here. The check the app runs today touches none, and the
// transaction is handed to a check as it is.
const tx = { name: 'the transaction of the caller' } as unknown as Tx

const request: ScreeningRequest = {
  subject: { type: 'transfer', id: 'tr_1' },
  customerId: 'cust_1',
  direction: 'out',
  asset: 'USD',
  amount: 120_50n,
  counterparty: { kind: 'bank_account', reference: 'dest_1' },
}

const context: ScreeningContext = {
  actor: { type: 'user', id: 'user_jordan' },
  requestId: 'req_abc12345',
}

afterEach(() => overrideScreening(undefined))

describe('screen', () => {
  it('clears everything until the holds module supplies its check', async () => {
    const requests: ScreeningRequest[] = [
      request,
      { ...request, direction: 'in', counterparty: null },
      { ...request, asset: 'ACUSD', amount: 10n ** 30n },
      {
        ...request,
        counterparty: { kind: 'chain_address', reference: 'addr_1' },
      },
    ]
    for (const each of requests) {
      expect(await screen(tx, each, context)).toEqual({ outcome: 'clear' })
    }
  })

  it('refuses a request no check could answer, before any check runs', async () => {
    const check = vi.fn<ScreeningCheck>(async () => ({ outcome: 'clear' }))
    overrideScreening(check)

    await expect(
      screen(tx, { ...request, amount: 0n }, context)
    ).rejects.toBeInstanceOf(ScreeningError)
    expect(check).not.toHaveBeenCalled()
  })

  it.each<[string, Record<string, unknown>]>([
    ['a direction it does not know', { direction: 'sideways' }],
    ['an asset it does not know', { asset: 'XYZ' }],
    ['an amount as a number', { amount: 12050 }],
    ['an amount as a string', { amount: '120.50' }],
    [
      'a counterparty of a kind it does not know',
      { counterparty: { kind: 'iban', reference: 'x' } },
    ],
  ])('refuses %s, and never clears it', async (_, patch) => {
    const malformed = { ...request, ...patch } as unknown as ScreeningRequest
    await expect(screen(tx, malformed, context)).rejects.toBeInstanceOf(
      ScreeningError
    )
  })
})

describe('overrideScreening', () => {
  it('puts another check in place, and hands it what the caller gave', async () => {
    const hold: ScreeningDecision = {
      outcome: 'hold',
      holdId: 'hold_9',
      reason: 'SCREENING_AMOUNT_LIMIT',
    }
    const check = vi.fn<ScreeningCheck>(async () => hold)
    overrideScreening(check)

    expect(await screen(tx, request, context)).toEqual(hold)
    expect(check).toHaveBeenCalledOnce()
    expect(check).toHaveBeenCalledWith(tx, request, context)
  })

  it('lets a test decide per request', async () => {
    overrideScreening(async (_tx, { amount }) =>
      amount > 1_000_00n
        ? {
            outcome: 'hold',
            holdId: 'hold_1',
            reason: 'SCREENING_AMOUNT_LIMIT',
          }
        : { outcome: 'clear' }
    )
    expect((await screen(tx, request, context)).outcome).toBe('clear')
    expect(
      (await screen(tx, { ...request, amount: 5_000_00n }, context)).outcome
    ).toBe('hold')
  })

  it('takes the check out again with undefined', async () => {
    overrideScreening(async () => ({
      outcome: 'hold',
      holdId: 'hold_9',
      reason: 'SCREENING_AMOUNT_LIMIT',
    }))
    overrideScreening(undefined)
    expect(await screen(tx, request, context)).toEqual({ outcome: 'clear' })
  })

  it('refuses a decision no flow could act on, whoever made it', async () => {
    overrideScreening(async () => ({
      outcome: 'hold',
      holdId: 'hold_9',
      reason: 'Looks risky to me',
    }))
    await expect(screen(tx, request, context)).rejects.toBeInstanceOf(
      ScreeningError
    )

    overrideScreening(async () => ({
      outcome: 'hold',
      holdId: '',
      reason: 'X',
    }))
    await expect(screen(tx, request, context)).rejects.toBeInstanceOf(
      ScreeningError
    )
  })

  it('lets what a check throws reach the caller, so its transaction rolls back', async () => {
    overrideScreening(async () => {
      throw new Error('the rules table is missing')
    })
    await expect(screen(tx, request, context)).rejects.toThrow(
      'the rules table is missing'
    )
  })
})
