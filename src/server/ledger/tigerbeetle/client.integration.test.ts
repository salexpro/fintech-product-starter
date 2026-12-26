import { randomUUID } from 'node:crypto'
import type { Account, Transfer } from 'tigerbeetle-node'
import { CreateTransferStatus } from 'tigerbeetle-node/dist/bindings.js'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { tigerBeetleInfo } from '~test/setup/test-tigerbeetle'
import { evictOthers } from '~test/support/tigerbeetle-clients'
import {
  startProxy,
  type TigerBeetleProxy,
} from '~test/support/tigerbeetle-proxy'

import { LedgerOutcomeUnknownError, LedgerUnreachableError } from '../errors'
import { closeLedger, SILENCE_MS, tigerBeetle } from './client'
import { uuidToInt } from './ids'

// The shared client against a real TigerBeetle, over a connection that can
// lose what is sent. Its timing is tested in client.test.ts

const newId = () => uuidToInt(randomUUID())

const account = (): Account => ({
  id: newId(),
  debits_pending: 0n,
  debits_posted: 0n,
  credits_pending: 0n,
  credits_posted: 0n,
  user_data_128: 0n,
  user_data_64: 0n,
  user_data_32: 0,
  reserved: 0,
  ledger: 1,
  code: 1,
  flags: 0,
  timestamp: 0n,
})
const [from, to] = [account(), account()]

const transfer = (): Transfer => ({
  id: newId(),
  debit_account_id: from.id,
  credit_account_id: to.id,
  amount: 1n,
  pending_id: 0n,
  user_data_128: 0n,
  user_data_64: 0n,
  user_data_32: 0,
  timeout: 0,
  ledger: 1,
  code: 1,
  flags: 0,
  timestamp: 0n,
})

/** Sends one transfer in a call of its own, and says what it was answered. */
const send = async (sent = transfer()) => {
  const [{ status }] = await tigerBeetle.createTransfers([sent])
  return CreateTransferStatus[status]
}
const received = async (ledger = tigerBeetle) =>
  (await ledger.lookupAccounts([to.id]))[0].credits_posted

describe.skipIf(!tigerBeetleInfo)('the shared TigerBeetle client', () => {
  let proxy: TigerBeetleProxy

  beforeAll(async () => {
    proxy = await startProxy(tigerBeetleInfo!.addresses)
    vi.stubEnv('TIGERBEETLE_ADDRESSES', proxy.address)
    vi.stubEnv('TIGERBEETLE_CLUSTER_ID', tigerBeetleInfo!.clusterId)
    await tigerBeetle.createAccounts([from, to])
  })
  // Each test starts on a new client, which has said hello
  beforeEach(async () => {
    closeLedger()
    await tigerBeetle.lookupAccounts([])
    proxy.requests = 0
    proxy.clients.clear()
  })
  afterEach(() => proxy.lose('nothing'))
  afterAll(async () => {
    closeLedger()
    await proxy?.close()
    vi.unstubAllEnvs()
  })

  it('puts many small calls made at once into a few requests', async () => {
    const before = await received()
    proxy.requests = 0
    const answers = await Promise.all(Array.from({ length: 200 }, () => send()))
    expect(new Set(answers)).toEqual(new Set(['created']))
    expect(await received()).toBe(before + 200n)
    // One for the call that went first, one or two for the other 199, and
    // one for the balance
    expect(proxy.requests).toBeLessThanOrEqual(5)
    expect(proxy.clients.size).toBe(1)
  })

  it('keeps its client when the module is loaded again', async () => {
    await received()
    vi.resetModules()
    const again = await import('./client')
    expect(again.tigerBeetle).not.toBe(tigerBeetle)
    await again.tigerBeetle.lookupAccounts([to.id])
    expect(proxy.clients.size).toBe(1)
  })

  it('sends every call once more when the answers are lost, on one new client, and nothing happens twice', async () => {
    const before = await received()
    proxy.clients.clear()
    proxy.lose('answers')
    const answers = await Promise.all(Array.from({ length: 20 }, () => send()))
    // The call that went first had arrived. The others had not been sent
    expect(answers.toSorted()).toEqual([
      ...Array.from({ length: 19 }, () => 'created'),
      'exists',
    ])
    expect(await received()).toBe(before + 20n)
    expect(proxy.clients.size).toBe(2)
  })

  it('says a write may have happened, and a read did not, when TigerBeetle stays silent', async () => {
    proxy.lose('everything')
    const startedAt = performance.now()
    const [write, read] = await Promise.allSettled([send(), received()])
    expect(performance.now() - startedAt).toBeLessThan(2 * SILENCE_MS + 1_000)
    expect(write).toMatchObject({
      reason: expect.any(LedgerOutcomeUnknownError),
    })
    expect(read).toMatchObject({ reason: expect.any(LedgerUnreachableError) })
    for (const { reason } of [write, read] as PromiseRejectedResult[]) {
      expect(`${reason} ${reason.cause}`).not.toContain('127.0.0.1')
    }

    // The next call opens a client that works
    proxy.lose('nothing')
    expect(await send()).toBe('created')
  })

  it('answers every call that finds its session ended, those that come meanwhile too', async () => {
    // Straight to TigerBeetle: the proxy is in this process, and stands
    // still while it is busy
    closeLedger()
    vi.stubEnv('TIGERBEETLE_ADDRESSES', tigerBeetleInfo!.addresses)
    vi.resetModules()
    const { tigerBeetle: direct } = await import('./client')
    const before = await received(direct)
    await evictOthers()

    // Two calls are made at once, and the end of the session comes in
    // while this process is too busy to hear of it. A third call now stops
    // the process, if the second waits inside the client
    const call = () => direct.createTransfers([transfer()])
    const calls = [call(), call()]
    const busyUntil = performance.now() + 20
    while (performance.now() < busyUntil);
    calls.push(call())

    const answers = (await Promise.all(calls)).flat()
    expect(answers.map(({ status }) => CreateTransferStatus[status])).toEqual([
      'created',
      'created',
      'created',
    ])
    expect(await received(direct)).toBe(before + 3n)
  })
})
