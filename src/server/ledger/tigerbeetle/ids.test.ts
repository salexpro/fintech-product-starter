import { describe, expect, it } from 'vitest'

import {
  accountIdOf,
  allowedId,
  intToUuid,
  namespaceTag,
  transferIdOf,
  turnAccountIdOf,
  turnIdOf,
  uuidToInt,
} from './ids'

// These ids are in ledgers nobody can edit. If a pinned one changes, a
// retry of a journal posted before the change posts it a second time.

const namespace = '6f1d3c9e-0b52-4c1a-8f43-2a7d5e90b1c4'
const row = 'c0a8012e-7d31-4b6f-9a55-1e2f3a4b5c6d'
const reference = '0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a'
const settled = { kind: 'deposit.settled', reference }
const undone = {
  kind: 'deposit.settled.reverted',
  reference,
  reverses: 'ab'.repeat(32),
}

describe('ids for TigerBeetle', () => {
  it('are the ones they always were', () => {
    expect({
      account: accountIdOf(namespace, {
        id: row,
        asset: 'USD',
        bucket: 'available',
      }),
      transfer: transferIdOf(namespace, settled, 0, 0),
      secondLeg: transferIdOf(namespace, settled, 1, 0),
      secondAttempt: transferIdOf(namespace, settled, 0, 1),
      reversal: transferIdOf(namespace, undone, 0, 0),
      turn: turnIdOf(namespace, `transfer:${reference}`, 1),
      turnAccounts: [turnAccountIdOf('debit'), turnAccountIdOf('credit')],
      tag: namespaceTag(namespace),
    }).toEqual({
      account: 0xeec761a22a92cd2d90eeff11052d199cn,
      transfer: 0xd0f2965474681cdc35a04faf9f5d141fn,
      secondLeg: 0x74c8d8dafff1c10a7dd8cf58a7598cfbn,
      secondAttempt: 0xf8f49f8236bf0b616cbc6b85b3d9d767n,
      reversal: 0x53efa5d6d05b640ac59de5126c2c2a65n,
      turn: 0xbbfdbe2c7aa7d8ce4cd4605232deeeffn,
      turnAccounts: [
        0xfdaf8f72789dc1daa3707fa3f05eec4bn,
        0xd6a71adc2eb54d5effbd31214aa620ean,
      ],
      tag: 0xfb07449591f40842n,
    })
  })

  it('differ in every part they are made of', () => {
    const other = '7f1d3c9e-0b52-4c1a-8f43-2a7d5e90b1c4'
    const account = { id: row, asset: 'USD', bucket: 'available' } as const
    const ids = [
      accountIdOf(namespace, account),
      accountIdOf(other, account),
      accountIdOf(namespace, { ...account, id: other }),
      accountIdOf(namespace, { ...account, asset: 'ACUSD' }),
      accountIdOf(namespace, { ...account, bucket: 'locked' }),
      transferIdOf(namespace, settled, 0, 0),
      transferIdOf(other, settled, 0, 0),
      transferIdOf(namespace, { ...settled, kind: 'deposit.initiated' }, 0, 0),
      transferIdOf(namespace, { ...settled, reference: other }, 0, 0),
      transferIdOf(namespace, settled, 1, 0),
      transferIdOf(namespace, settled, 0, 1),
      transferIdOf(namespace, undone, 0, 0),
      turnIdOf(namespace, `transfer:${reference}`, 1),
      turnIdOf(other, `transfer:${reference}`, 1),
      turnIdOf(namespace, `order:${reference}`, 1),
      turnIdOf(namespace, `transfer:${reference}`, 2),
    ]
    expect(new Set(ids).size).toBe(ids.length)
    expect(namespaceTag(other)).not.toBe(namespaceTag(namespace))
  })

  it('are the same for every journal that undoes one journal, whatever its kind', () => {
    expect(
      transferIdOf(namespace, { ...undone, kind: 'manual.fix' }, 0, 0)
    ).toBe(transferIdOf(namespace, undone, 0, 0))
  })

  it('are never 0 or the highest number, which TigerBeetle refuses', () => {
    const highest = 2n ** 128n - 1n
    expect(allowedId(0n)).toBe(1n)
    expect(allowedId(highest)).toBe(highest - 1n)
    expect(allowedId(5n)).toBe(5n)
  })
})

describe('uuidToInt', () => {
  it('reads a UUID as one number, in either case', () => {
    expect(uuidToInt('00000000-0000-0000-0000-0000000000ff')).toBe(255n)
    expect(uuidToInt(row.toUpperCase())).toBe(uuidToInt(row))
    expect(uuidToInt(row).toString(16)).toBe(row.replaceAll('-', ''))
  })

  it('goes both ways, with the zeros a number leaves out', () => {
    for (const uuid of [row, '00000000-0000-4000-8000-0000000000ff']) {
      expect(intToUuid(uuidToInt(uuid))).toBe(uuid)
    }
  })

  it('refuses what is not a UUID, and the one a query would read as any', () => {
    for (const bad of ['funding', '', '00000000-0000-0000-0000-000000000000']) {
      expect(() => uuidToInt(bad)).toThrow(RangeError)
    }
  })
})
