import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import { mockProviderRecords } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { mockStore } from '../mock'
import { createMockScreening } from './mock'
import type { ScreeningPort, ScreeningProviderRequest } from './port'

let t: TestDb
let provider: ScreeningPort

beforeAll(async () => {
  t = await createTestDb()
  provider = createMockScreening({
    store: mockStore('screening', { db: () => t.db }),
  })
})

afterAll(() => t.close())

const requestOf = (
  patch: Partial<ScreeningProviderRequest> = {}
): ScreeningProviderRequest => {
  const id = crypto.randomUUID()
  return {
    key: `screening:transfer:${id}`,
    subject: { type: 'transfer', id },
    customerId: crypto.randomUUID(),
    direction: 'out',
    asset: 'USD',
    amount: 120_50n,
    counterparty: { kind: 'bank_account', reference: '9900004321' },
    ...patch,
  }
}

const checksUnder = (key: string) =>
  t.db
    .select()
    .from(mockProviderRecords)
    .where(
      and(
        eq(mockProviderRecords.kind, 'screening'),
        eq(mockProviderRecords.idempotencyKey, key)
      )
    )

describe('the mock screening provider', () => {
  it('clears an ordinary movement, with a reference for its check', async () => {
    const request = requestOf()

    const verdict = await provider.screen(request)

    expect(verdict).toEqual({
      outcome: 'clear',
      reference: expect.stringMatching(/^mock_scr_[0-9a-f-]{36}$/),
    })
    const [check] = await checksUnder(request.key)
    expect(check).toMatchObject({
      reference: verdict.reference,
      data: {
        subjectType: 'transfer',
        subjectId: request.subject.id,
        asset: 'USD',
        amount: '120.50',
        outcome: 'clear',
        reason: null,
        details: {},
      },
    })
  })

  it('asks for a review of a magic amount, and says what matched', async () => {
    expect(await provider.screen(requestOf({ amount: 250_66n }))).toEqual({
      outcome: 'review',
      reason: 'SCREENING_PROVIDER_REVIEW',
      reference: expect.stringMatching(/^mock_scr_/),
      details: { matched: 'magic_amount' },
    })
  })

  it('asks for a review of a watched counterparty', async () => {
    expect(
      await provider.screen(
        requestOf({
          counterparty: { kind: 'bank_account', reference: '9900000002' },
        })
      )
    ).toMatchObject({
      outcome: 'review',
      reason: 'SCREENING_COUNTERPARTY_WATCHED',
      details: {
        matched: 'counterparty',
        listedAs: 'Example Collections',
        list: 'law_enforcement',
      },
    })
  })

  it('keeps an amount as a decimal string with every decimal of its asset', async () => {
    const request = requestOf({ asset: 'ACUSD', amount: 12_345678n })
    await provider.screen(request)
    const [check] = await checksUnder(request.key)
    expect(check.data).toMatchObject({ asset: 'ACUSD', amount: '12.345678' })
  })

  it('gives a repeated call its first answer, and starts no second check', async () => {
    const request = requestOf({ amount: 250_66n })

    const first = await provider.screen(request)
    const again = await provider.screen(request)

    expect(again).toEqual(first)
    expect(await checksUnder(request.key)).toHaveLength(1)
  })

  it('answers many calls with one key at the same moment with one check', async () => {
    const request = requestOf({ amount: 99_66n })

    const verdicts = await Promise.all(
      Array.from({ length: 6 }, () => provider.screen(request))
    )

    expect(new Set(verdicts.map((verdict) => verdict.reference)).size).toBe(1)
    expect(await checksUnder(request.key)).toHaveLength(1)
  })

  it('answers the key, not the request: a changed repeat still gets the first answer', async () => {
    const request = requestOf({ amount: 250_66n })
    const first = await provider.screen(request)

    // The same key with an amount that would be clear by itself
    expect(await provider.screen({ ...request, amount: 120_50n })).toEqual(
      first
    )
  })

  it('gives two subjects two checks', async () => {
    const one = await provider.screen(requestOf())
    const other = await provider.screen(requestOf())
    expect(one.reference).not.toBe(other.reference)
  })

  it('keeps its check when the transaction around the call rolls back', async () => {
    const request = requestOf({ amount: 250_66n })
    let reference = ''

    await expect(
      withTx(t.db, async () => {
        reference = (await provider.screen(request)).reference
        throw new Error('the handler failed after its call')
      })
    ).rejects.toThrow('the handler failed after its call')

    // A vendor has taken the call. The retry gets the same check.
    expect((await provider.screen(request)).reference).toBe(reference)
    expect(await checksUnder(request.key)).toHaveLength(1)
  })
})
