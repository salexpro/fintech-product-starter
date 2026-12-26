import { randomUUID } from 'node:crypto'
import type { Account, Client, QueryFilter, Transfer } from 'tigerbeetle-node'
import {
  AccountFlags,
  CreateAccountStatus,
  CreateTransferStatus,
  TransferFlags,
} from 'tigerbeetle-node/dist/bindings.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ASSET_LEDGERS, BUCKET_CODES } from '~domain/ledger/codes'
import { testNamespace, tigerBeetleInfo } from '~test/setup/test-tigerbeetle'
import { evictOthers, openClient } from '~test/support/tigerbeetle-clients'

import { namespaceTag, uuidToInt } from './ids'

// What TigerBeetle does that this store is built on, asked of a real one
// with its own client. Each test is named after the fact. When one fails
// after an upgrade, the code that rests on it is wrong, not the test.

const { linked } = TransferFlags
const tag = namespaceTag(testNamespace)
const newId = () => uuidToInt(randomUUID())

const account = (fields: Partial<Account> = {}): Account => ({
  id: newId(),
  debits_pending: 0n,
  debits_posted: 0n,
  credits_pending: 0n,
  credits_posted: 0n,
  user_data_128: 0n,
  user_data_64: tag,
  user_data_32: 0,
  reserved: 0,
  ledger: ASSET_LEDGERS.USD,
  code: BUCKET_CODES.available,
  flags: 0,
  timestamp: 0n,
  ...fields,
})

const filter = (fields: Partial<QueryFilter> = {}): QueryFilter => ({
  user_data_128: 0n,
  user_data_64: tag,
  user_data_32: 0,
  ledger: 0,
  code: 0,
  timestamp_min: 0n,
  timestamp_max: 0n,
  limit: 100,
  flags: 0,
  ...fields,
})

describe.skipIf(!tigerBeetleInfo)('TigerBeetle', () => {
  let client: Client
  // Money comes from `bank`, which has no limit. `customer` may not go
  // below zero, and starts with 100
  const bank = account()
  const customer = account({
    flags: AccountFlags.debits_must_not_exceed_credits,
  })

  const transfer = (amount: bigint, fields: Partial<Transfer> = {}) =>
    ({
      id: newId(),
      debit_account_id: bank.id,
      credit_account_id: customer.id,
      amount,
      pending_id: 0n,
      user_data_128: 0n,
      user_data_64: tag,
      user_data_32: 0,
      timeout: 0,
      ledger: ASSET_LEDGERS.USD,
      code: 1,
      flags: 0,
      timestamp: 0n,
      ...fields,
    }) satisfies Transfer
  /** The customer pays `amount` back. */
  const spend = (amount: bigint, fields: Partial<Transfer> = {}) =>
    transfer(amount, {
      debit_account_id: customer.id,
      credit_account_id: bank.id,
      ...fields,
    })

  /** What each leg was answered, in words. */
  const send = async (...legs: Transfer[]) =>
    (await client.createTransfers(legs)).map(
      ({ status }) => CreateTransferStatus[status]
    )
  const balance = async () => {
    const [{ credits_posted, debits_posted }] = await client.lookupAccounts([
      customer.id,
    ])
    return credits_posted - debits_posted
  }

  beforeAll(async () => {
    client = await openClient()
    await client.createAccounts([bank, customer])
    await send(transfer(100n))
  })
  afterAll(() => client?.destroy())

  it('takes an account again as `exists`, and refuses it with other flags', async () => {
    const answers = await client.createAccounts([
      customer,
      { ...customer, flags: 0 },
    ])
    expect(answers.map(({ status }) => CreateAccountStatus[status])).toEqual([
      'exists',
      'exists_with_different_flags',
    ])
  })

  it('writes a chain whole or not at all', async () => {
    const before = await balance()
    const [first, last] = [transfer(5n, { flags: linked }), spend(1_000_000n)]
    expect(await send(first, last)).toEqual([
      'linked_event_failed',
      'exceeds_credits',
    ])
    expect(await balance()).toBe(before)
    expect(await client.lookupTransfers([first.id, last.id])).toEqual([])

    expect(await send(transfer(5n, { flags: linked }), spend(5n))).toEqual([
      'created',
      'created',
    ])
  })

  it('takes the legs in order, each against what the ones before it left', async () => {
    const before = await balance()
    const all = before + 7n
    expect(await send(transfer(7n, { flags: linked }), spend(all))).toEqual([
      'created',
      'created',
    ])
    expect(await send(spend(1n, { flags: linked }), transfer(1n))).toEqual([
      'exceeds_credits',
      'linked_event_failed',
    ])
    await send(transfer(before))
  })

  it('keeps the chains of calls that share a request apart', async () => {
    const [good, bad, alsoGood] = await Promise.all([
      send(transfer(1n, { flags: linked }), spend(1n)),
      send(transfer(1n, { flags: linked }), spend(1_000_000n)),
      send(transfer(1n, { flags: linked }), spend(1n)),
    ])
    expect(good).toEqual(['created', 'created'])
    expect(bad).toEqual(['linked_event_failed', 'exceeds_credits'])
    expect(alsoGood).toEqual(['created', 'created'])
  })

  it('answers a chain sent again with `exists` for its first leg and `linked_event_failed` for the rest', async () => {
    const chain = [
      transfer(1n, { flags: linked }),
      transfer(1n, { flags: linked }),
      spend(2n),
    ]
    expect(await send(...chain)).toEqual(['created', 'created', 'created'])
    const before = await balance()
    expect(await send(...chain)).toEqual([
      'exists',
      'linked_event_failed',
      'linked_event_failed',
    ])
    expect(await balance()).toBe(before)
  })

  it('keeps refusing an id it refused for not enough funds, once the funds are there', async () => {
    const amount = (await balance()) + 50n
    const refused = spend(amount)
    expect(await send(refused)).toEqual(['exceeds_credits'])
    await send(transfer(50n))
    expect(await send(refused)).toEqual(['id_already_failed'])
    expect(await send(spend(amount))).toEqual(['created'])
    await send(transfer(amount))
  })

  it('spends only the id that broke a chain, not those before or after it', async () => {
    const [before, broke, after] = [transfer(1n), spend(1_000_000n), spend(1n)]
    const chain = [
      { ...before, flags: linked },
      { ...broke, flags: linked },
      after,
    ]
    await send(...chain)
    expect(await send(...chain)).toEqual([
      'linked_event_failed',
      'id_already_failed',
      'linked_event_failed',
    ])
    expect(await send(before)).toEqual(['created'])
    expect(await send(broke)).toEqual(['id_already_failed'])
    expect(await send(after)).toEqual(['created'])
  })

  it('refuses an overdraft on either side, by a flag on the account', async () => {
    const held = account({
      flags: AccountFlags.credits_must_not_exceed_debits,
    })
    await client.createAccounts([held])
    expect(await send(spend((await balance()) + 1n))).toEqual([
      'exceeds_credits',
    ])
    expect(
      await send(
        transfer(1n, { debit_account_id: bank.id, credit_account_id: held.id })
      )
    ).toEqual(['exceeds_debits'])
  })

  it('refuses an id it holds when the amount is another, and changes nothing', async () => {
    const posted = transfer(10n)
    await send(posted)
    const before = await balance()
    expect(await send({ ...posted, amount: 11n })).toEqual([
      'exists_with_different_amount',
    ])
    expect(await send(posted)).toEqual(['exists'])
    expect(await balance()).toBe(before)
  })

  it('compares `linked` too: a leg sent again in another place of a chain is not `exists`', async () => {
    const last = transfer(1n)
    await send(transfer(1n, { flags: linked }), last)
    expect(await send(last)).toEqual(['exists'])
    expect(await send({ ...last, flags: linked }, transfer(1n))).toEqual([
      'exists_with_different_flags',
      'linked_event_failed',
    ])
  })

  // The guard of a chain (turns.ts) is a transfer of nothing. Those below
  // are what makes it one
  const guard = (fields: Partial<Transfer> = {}) =>
    transfer(0n, { user_data_32: 1, flags: linked, ...fields })

  it('takes a transfer of nothing, alone or first in a chain', async () => {
    const before = await balance()
    expect(await send(guard({ flags: 0 }))).toEqual(['created'])
    expect(await send(guard(), spend(1n))).toEqual(['created', 'created'])
    expect(await balance()).toBe(before - 1n)
    await send(transfer(1n))
  })

  it('does not spend the id of a guard when another leg breaks the chain', async () => {
    const first = guard()
    for (let refusal = 0; refusal < 3; refusal++) {
      expect(await send(first, spend(1_000_000n))).toEqual([
        'linked_event_failed',
        'exceeds_credits',
      ])
    }
    expect(await client.lookupTransfers([first.id])).toEqual([])
    expect(await send(first, transfer(1n))).toEqual(['created', 'created'])
  })

  it('stops a chain at a guard it holds, whatever its fields, and spends no id behind it', async () => {
    const first = guard()
    await send(first, transfer(1n))
    const before = await balance()
    const next = spend(1n)
    for (const [fields, answer] of [
      [{}, 'exists'],
      [{ user_data_32: 2 }, 'exists_with_different_user_data_32'],
      [{ user_data_128: newId() }, 'exists_with_different_user_data_128'],
    ] as const) {
      expect(await send({ ...first, ...fields }, next)).toEqual([
        answer,
        'linked_event_failed',
      ])
    }
    expect(await send({ ...first, flags: 0 })).toEqual([
      'exists_with_different_flags',
    ])
    expect(await balance()).toBe(before)
    expect(await send(next)).toEqual(['created'])
  })

  it('writes the legs of a chain right behind its first, whatever else comes at once', async () => {
    const chains = Array.from({ length: 50 }, (_, n) => [
      guard({ user_data_32: 1 + (n % 3) }),
      ...Array.from({ length: 1 + (n % 3) }, (_leg, index) =>
        transfer(1n, { flags: index < n % 3 ? linked : 0 })
      ),
    ])
    await Promise.all(chains.map((chain) => send(...chain)))
    for (const [{ id }, ...legs] of chains) {
      const [first] = await client.lookupTransfers([id])
      const behind = await client.queryTransfers(
        filter({
          timestamp_min: first.timestamp + 1n,
          limit: first.user_data_32,
        })
      )
      expect(behind.map((leg) => leg.id)).toEqual(legs.map((leg) => leg.id))
    }
  })

  it('finds transfers by reference and kind, oldest first, and reads 0 as any', async () => {
    const reference = newId()
    const mine = { user_data_128: reference, code: 102 }
    const legs = [transfer(1n, mine), transfer(2n, mine), transfer(3n, mine)]
    await send(
      ...legs,
      transfer(4n, { ...mine, code: 101 }),
      transfer(5n, { ...mine, user_data_128: newId() }),
      // The same reference in another database on this cluster
      transfer(6n, { ...mine, user_data_64: tag + 1n })
    )
    const amounts = async (fields: Partial<QueryFilter>) =>
      (await client.queryTransfers(filter(fields))).map(({ amount }) => amount)

    expect(await amounts(mine)).toEqual([1n, 2n, 3n])
    expect(await amounts({ ...mine, limit: 2 })).toEqual([1n, 2n])
    expect(await amounts({ ...mine, code: 0 })).toEqual([1n, 2n, 3n, 4n])
    expect(await amounts({ ...mine, user_data_64: 0n })).toEqual([
      1n,
      2n,
      3n,
      6n,
    ])
    // The next page starts after the last timestamp of this one
    const [first] = await client.queryTransfers(filter({ ...mine, limit: 1 }))
    expect(
      await amounts({ ...mine, timestamp_min: first.timestamp + 1n })
    ).toEqual([2n, 3n])
  })

  it('finds accounts by their owner in the same way', async () => {
    const owner = newId()
    const buckets = [
      account({ user_data_128: owner, code: BUCKET_CODES.available }),
      account({ user_data_128: owner, code: BUCKET_CODES.locked }),
    ]
    await client.createAccounts([...buckets, account()])
    const found = await client.queryAccounts(filter({ user_data_128: owner }))
    expect(found.map(({ id }) => id)).toEqual(buckets.map(({ id }) => id))
  })

  it('takes a query for 8,189 records, none for 0, and its client refuses more', async () => {
    const ask = (limit: number) => client.queryTransfers(filter({ limit }))
    expect((await ask(8_189)).length).toBeGreaterThan(1)
    expect(await ask(0)).toEqual([])
    await expect(ask(8_190)).rejects.toMatchObject({
      code: 'ERR_TOO_MUCH_DATA',
    })
  })

  it('takes no chain of more than 8,189 legs', async () => {
    const legs = Array.from({ length: 8_190 }, () => transfer(1n))
    await expect(send(...legs)).rejects.toMatchObject({
      code: 'ERR_TOO_MUCH_DATA',
    })
  })

  it('gives every record a later timestamp than the one before it', async () => {
    const answers = []
    for (let round = 0; round < 20; round++) {
      answers.push(
        ...(await client.createTransfers([transfer(1n), transfer(1n)]))
      )
    }
    const times = answers.map(({ timestamp }) => timestamp)
    expect(times.length).toBe(40)
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThan(times[i - 1])
    }
  })

  // Last: it ends the session of `client` as well
  it('ends the session that was quiet longest, and its client answers only the call it had sent', async () => {
    const quiet = await openClient()
    await quiet.lookupAccounts([bank.id])
    await evictOthers()

    const sent = quiet.lookupAccounts([bank.id])
    let settled = false
    const behind = quiet
      .lookupAccounts([bank.id])
      .finally(() => (settled = true))
    behind.catch(() => {})
    await expect(sent).rejects.toMatchObject({ code: 'ERR_CLIENT_EVICTED' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(settled).toBe(false)

    quiet.destroy()
    await expect(behind).rejects.toMatchObject({ code: 'ERR_CLIENT_CLOSED' })
  })
})
