import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { toIvms101 } from '~domain/travel-rule/ivms101'
import { mockProviderRecords } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { mockSettleSeconds } from '../mock'
import {
  createMockTravelRule,
  MOCK_COUNTERPARTIES,
  mockTravelRuleMarkdown,
} from './mock'
import type { SendExchangeInput, TravelRulePort } from './port'

let t: TestDb
let mock: TravelRulePort

beforeAll(async () => {
  t = await createTestDb()
  mock = createMockTravelRule({ db: () => t.db })
})
afterAll(() => t.close())

const now = new Date('2026-03-02T09:00:00.000Z')
const later = new Date(now.getTime() + mockSettleSeconds() * 1000)
const address = '0x5eed000000000000000000000000000000000001'

const message = (
  counterpartyId: string,
  key = `travel-rule:${crypto.randomUUID()}`
): SendExchangeInput => ({
  key,
  counterpartyId,
  message: {
    ivms101: toIvms101({
      originator: { kind: 'person', name: 'Tessa Vale', customerId: 'c1' },
      recipient: { kind: 'person', name: 'Nadia Ferro', address },
    }),
    transfer: { asset: 'ACUSD', amount: 25_000000n, address, requestedAt: now },
  },
  now,
})

const idOf = (outcome: string) =>
  MOCK_COUNTERPARTIES.find((row) => row.outcome === outcome)!.id

describe('the mock Travel Rule vendor', () => {
  it('answers after the delay, as the provider named does', async () => {
    const accepted = await mock.send(message(idOf('accepted')))
    expect(await mock.getExchange(accepted.reference, now)).toEqual({
      status: 'pending',
    })
    expect(await mock.getExchange(accepted.reference, later)).toEqual({
      status: 'accepted',
    })
    const declined = await mock.send(message(idOf('not_matched')))
    expect(await mock.getExchange(declined.reference, later)).toEqual({
      status: 'declined',
      reason: 'not_matched',
    })
    const silent = await mock.send(message(idOf('no_answer')))
    const nextYear = new Date(later.getTime() + 365 * 86_400_000)
    expect(await mock.getExchange(silent.reference, nextYear)).toEqual({
      status: 'pending',
    })
  })

  it('takes a message once under its key', async () => {
    const input = message(idOf('accepted'))
    const [first, second] = await Promise.all([
      mock.send(input),
      mock.send(input),
    ])
    expect(second).toEqual(first)
  })

  it('is down for one provider, and refuses one it does not know', async () => {
    await expect(mock.send(message(idOf('down')))).rejects.toMatchObject({
      retryable: true,
    })
    await expect(mock.send(message('nobody'))).rejects.toMatchObject({
      retryable: false,
    })
    await expect(mock.getExchange('nothing', now)).rejects.toMatchObject({
      retryable: false,
    })
  })

  it('knows two kinds of address by their ending', async () => {
    const ask = (ending: string) =>
      mock.assessAddress({
        address: `${address.slice(0, -2)}${ending}`,
        customerId: 'c1',
        key: 'k',
      })
    expect(await ask('e1')).toEqual({
      holderId: idOf('accepted'),
      controlShown: true,
    })
    expect(await ask('00')).toEqual({ holderId: null, controlShown: false })
    expect(await ask('01')).toEqual({ holderId: null, controlShown: true })
  })

  it('keeps no name and no address', async () => {
    await mock.send(message(idOf('accepted')))
    const kept = JSON.stringify(await t.db.select().from(mockProviderRecords))
    expect(kept).not.toMatch(/Tessa|Vale|Nadia|Ferro/)
    expect(kept).not.toContain(address)
  })

  it('is in docs/providers/travel-rule.md as it behaves', () => {
    const doc = readFileSync(
      new URL('../../../../docs/providers/travel-rule.md', import.meta.url),
      'utf8'
    )
    // Prettier pads the cells of the table in the docs
    const plain = (text: string) =>
      text.replace(/-{3,}/g, '---').replace(/ +/g, ' ')
    expect(plain(doc)).toContain(plain(mockTravelRuleMarkdown()))
  })
})
