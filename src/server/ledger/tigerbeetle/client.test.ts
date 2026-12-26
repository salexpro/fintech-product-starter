import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LedgerOutcomeUnknownError, LedgerUnreachableError } from '../errors'
import { closeLedger, SILENCE_MS, tigerBeetle } from './client'

// How long a call waits, on a made-up client and clock. What the real
// client and server do is in client.integration.test.ts

/** Calls a client was given and has not answered. */
interface Sent {
  answer(value: unknown[]): void
  refuse(code: string): void
}
interface FakeClient {
  sent: Sent[]
  closed: boolean
}
const clients: FakeClient[] = []

vi.mock('tigerbeetle-node', () => ({
  createClient: () => {
    const client: FakeClient = { sent: [], closed: false }
    clients.push(client)
    const refusal = (code: string) => Object.assign(new Error(code), { code })
    const request = () =>
      new Promise((resolve, reject) => {
        if (client.closed) return reject(refusal('ERR_CLIENT_CLOSED'))
        client.sent.push({
          answer: resolve,
          refuse: (code) => reject(refusal(code)),
        })
      })
    return {
      lookupAccounts: request,
      createTransfers: request,
      destroy: () => {
        client.closed = true
        for (const { refuse } of client.sent) refuse('ERR_CLIENT_CLOSED')
      },
    }
  },
}))

const read = () => tigerBeetle.lookupAccounts([1n])
const write = () => tigerBeetle.createTransfers([])
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** What became of a call so far. */
function follow(call: Promise<unknown>) {
  const seen: { answer?: unknown; error?: unknown } = {}
  call.then(
    (answer) => (seen.answer = answer),
    (error) => (seen.error = error)
  )
  return seen
}

beforeEach(async () => {
  vi.stubEnv('TIGERBEETLE_ADDRESSES', '127.0.0.1:3001')
  vi.stubEnv('TIGERBEETLE_CLUSTER_ID', '0')
  vi.useFakeTimers()
})
afterEach(() => {
  closeLedger()
  clients.length = 0
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('a call to TigerBeetle', () => {
  it('goes ahead alone when the client was idle, and the others follow its answer', async () => {
    const calls = [read(), read(), read()].map(follow)
    await pass(0)
    expect(clients).toHaveLength(1)
    expect(clients[0].sent).toHaveLength(1)
    clients[0].sent[0].answer(['first'])
    await pass(0)
    expect(calls[0].answer).toEqual(['first'])
    expect(clients[0].sent).toHaveLength(3)
  })

  it('is sent once more, with the others, when nothing was answered in time', async () => {
    const calls = [write(), write()].map(follow)
    await pass(SILENCE_MS - 1)
    expect(clients[0].closed).toBe(false)
    await pass(1)
    expect(clients.map(({ closed }) => closed)).toEqual([true, false])
    clients[1].sent[0].answer(['one'])
    await pass(0)
    clients[1].sent[1].answer(['two'])
    await pass(0)
    expect(calls).toEqual([{ answer: ['one'] }, { answer: ['two'] }])
  })

  it('counts the silence from the last answer to any call', async () => {
    const first = follow(read())
    await pass(0)
    const second = follow(read())
    await pass(1_500)
    clients[0].sent[0].answer(['first'])
    await pass(SILENCE_MS - 1)
    expect(first.answer).toEqual(['first'])
    expect(clients[0].closed).toBe(false)
    await pass(1)
    expect(clients[0].closed).toBe(true)
    clients[1].sent[0].answer(['second'])
    await pass(0)
    expect(second.answer).toEqual(['second'])
  })

  it('gives up alone, and leaves the client open, when only others are answered', async () => {
    follow(read())
    await pass(0)
    const stuck = follow(write())
    clients[0].sent[0].answer([])
    await pass(0)
    for (let second = 1; second < 4; second++) {
      await pass(1_000)
      const other = follow(read())
      await pass(0)
      clients[0].sent.at(-1)!.answer([])
      await pass(0)
      expect(other.answer).toEqual([])
      expect(stuck).toEqual({})
    }
    await pass(1_000)
    expect(stuck.error).toBeInstanceOf(LedgerOutcomeUnknownError)
    expect(clients).toHaveLength(1)
    expect(clients[0].closed).toBe(false)
  })

  it('gives up after the second try, a write as unknown and a read as unreachable', async () => {
    const [unknown, unreachable] = [write(), read()].map(follow)
    await pass(2 * SILENCE_MS - 1)
    expect([unknown, unreachable]).toEqual([{}, {}])
    await pass(1)
    expect(unknown.error).toBeInstanceOf(LedgerOutcomeUnknownError)
    expect(unreachable.error).toBeInstanceOf(LedgerUnreachableError)
    expect(clients.map(({ closed }) => closed)).toEqual([true, true])
  })

  it.each([
    'ERR_CLIENT_EVICTED',
    'ERR_CLIENT_RELEASE_TOO_LOW',
    'ERR_CLIENT_RELEASE_TOO_HIGH',
  ])('is sent once more, on a new client, after %s', async (code) => {
    const call = follow(write())
    await pass(0)
    clients[0].sent[0].refuse(code)
    await pass(0)
    expect(clients.map(({ closed }) => closed)).toEqual([true, false])
    clients[1].sent[0].refuse(code)
    await pass(0)
    expect(call.error).toBeInstanceOf(LedgerOutcomeUnknownError)
    expect(call.error).toMatchObject({ cause: { code } })
    expect(clients).toHaveLength(2)
  })

  it('is not sent again when the call itself is wrong, and the client stays', async () => {
    const call = follow(write())
    await pass(0)
    clients[0].sent[0].refuse('ERR_TOO_MUCH_DATA')
    await pass(0)
    expect(call.error).toMatchObject({ code: 'ERR_TOO_MUCH_DATA' })
    expect(clients).toHaveLength(1)
    expect(clients[0].closed).toBe(false)
  })
})

describe('closeLedger', () => {
  it('closes the client, and does nothing without one', async () => {
    expect(() => closeLedger()).not.toThrow()
    follow(read())
    await pass(0)
    clients[0].sent[0].answer([])
    await pass(0)
    closeLedger()
    expect(clients[0].closed).toBe(true)
    // No timer is left behind to keep a script from ending
    expect(vi.getTimerCount()).toBe(0)
  })
})
