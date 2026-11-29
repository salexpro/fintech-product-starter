import { describe, expect, it, vi } from 'vitest'

import { isIdempotencyKey } from '~domain/idempotency/key'

import {
  createIdempotencyKeys,
  IDEMPOTENCY_KEY_HEADER,
  isSpentIdempotencyKeyError,
  sendWithIdempotencyKey,
} from './idempotency'

interface Transfer {
  amount: string
  asset: string
  destinationId: string
  memo?: string
}

const transfer: Transfer = {
  amount: '250.00',
  asset: 'USD',
  destinationId: 'dst_1',
}

/** Keys that count up, so tests can tell them apart. */
const counting = () => {
  let n = 0
  const generateKey = vi.fn(() => `key-${(n += 1)}`)
  return { keys: createIdempotencyKeys<Transfer>({ generateKey }), generateKey }
}

const apiError = (status: number, code?: string) =>
  Object.assign(new Error('request failed'), { status, code })

describe('idempotency keys', () => {
  it('makes a key the API accepts by default', () => {
    const key = createIdempotencyKeys<Transfer>().keyFor(transfer)
    expect(isIdempotencyKey(key)).toBe(true)
  })

  it('gives a resubmit of the same request the same key', () => {
    const { keys } = counting()
    expect(keys.keyFor(transfer)).toBe('key-1')
    expect(keys.keyFor({ ...transfer })).toBe('key-1')
  })

  it('does not depend on the order the fields were written in', () => {
    const { keys } = counting()
    const reordered: Transfer = {
      destinationId: 'dst_1',
      asset: 'USD',
      amount: '250.00',
    }
    expect(keys.keyFor(reordered)).toBe(keys.keyFor(transfer))
  })

  it('treats a missing field and an undefined one as the same request', () => {
    const { keys } = counting()
    expect(keys.keyFor({ ...transfer, memo: undefined })).toBe(
      keys.keyFor(transfer)
    )
  })

  it('gives an edited request a different key', () => {
    const { keys } = counting()
    expect(keys.keyFor(transfer)).toBe('key-1')
    expect(keys.keyFor({ ...transfer, amount: '251.00' })).toBe('key-2')
    expect(keys.keyFor({ ...transfer, memo: 'rent' })).toBe('key-3')
  })

  it('gives the first key back when the form is edited and restored', () => {
    const { keys } = counting()
    const first = keys.keyFor(transfer)
    keys.keyFor({ ...transfer, amount: '300.00' })
    expect(keys.keyFor(transfer)).toBe(first)
  })

  it('makes a key only when one is asked for, and one per content', () => {
    const { keys, generateKey } = counting()
    expect(generateKey).not.toHaveBeenCalled()
    keys.keyFor(transfer)
    keys.keyFor(transfer)
    keys.keyFor({ ...transfer, amount: '1.00' })
    expect(generateKey).toHaveBeenCalledTimes(2)
  })

  it('gives released content a new key next time', () => {
    const { keys } = counting()
    const first = keys.keyFor(transfer)
    keys.release(transfer, first)
    expect(keys.keyFor(transfer)).toBe('key-2')
  })

  it('keeps the current key when an older one is released', () => {
    const { keys } = counting()
    const first = keys.keyFor(transfer)
    keys.release(transfer, first)
    const second = keys.keyFor(transfer)
    // A late answer to the first request arrives now
    keys.release(transfer, first)
    expect(keys.keyFor(transfer)).toBe(second)
  })

  it('keeps the keys of other requests when one is released', () => {
    const { keys } = counting()
    const other = { ...transfer, amount: '9.00' }
    const first = keys.keyFor(transfer)
    const second = keys.keyFor(other)
    keys.release(transfer, first)
    expect(keys.keyFor(other)).toBe(second)
  })

  it('does nothing when a request that never had a key is released', () => {
    const { keys, generateKey } = counting()
    keys.release(transfer, 'key-0')
    expect(generateKey).not.toHaveBeenCalled()
    expect(keys.keyFor(transfer)).toBe('key-1')
  })

  it('never shares a key between two open forms', () => {
    const one = createIdempotencyKeys<Transfer>()
    const two = createIdempotencyKeys<Transfer>()
    expect(one.keyFor(transfer)).not.toBe(two.keyFor(transfer))
  })

  it('can compare requests by chosen fields only', () => {
    let n = 0
    const keys = createIdempotencyKeys<Transfer>({
      contentOf: (request) => `${request.amount}|${request.destinationId}`,
      generateKey: () => `key-${(n += 1)}`,
    })
    expect(keys.keyFor({ ...transfer, memo: 'a' })).toBe(
      keys.keyFor({ ...transfer, memo: 'b' })
    )
  })
})

describe('isSpentIdempotencyKeyError', () => {
  it('is true for the two answers that use a key up', () => {
    expect(
      isSpentIdempotencyKeyError(apiError(409, 'IDEMPOTENCY_CONFLICT'))
    ).toBe(true)
    expect(
      isSpentIdempotencyKeyError(apiError(409, 'IDEMPOTENCY_RESOURCE_CLOSED'))
    ).toBe(true)
  })

  it.each([
    ['still in progress', apiError(409, 'IDEMPOTENCY_IN_PROGRESS')],
    ['another conflict', apiError(409, 'STALE_ROW')],
    ['a conflict with no code', apiError(409)],
    [
      'the right code on the wrong status',
      apiError(400, 'IDEMPOTENCY_CONFLICT'),
    ],
    ['a step-up challenge', apiError(403, 'STEP_UP_REQUIRED')],
    ['a server error', apiError(503)],
    ['a network failure', new TypeError('fetch failed')],
    ['nothing', undefined],
    ['a string', 'IDEMPOTENCY_CONFLICT'],
  ])('is false for %s', (_, error) => {
    expect(isSpentIdempotencyKeyError(error)).toBe(false)
  })
})

describe('sendWithIdempotencyKey', () => {
  it('sends the key of the content in the header the API reads', async () => {
    const { keys } = counting()
    const send = vi.fn(async () => 'created')
    await sendWithIdempotencyKey(keys, transfer, send)
    expect(IDEMPOTENCY_KEY_HEADER).toBe('Idempotency-Key')
    expect(send).toHaveBeenCalledWith({ 'Idempotency-Key': 'key-1' })
  })

  it('hands back what the request answered', async () => {
    const { keys } = counting()
    const result = await sendWithIdempotencyKey(keys, transfer, async () => ({
      id: 'trf_1',
    }))
    expect(result).toEqual({ id: 'trf_1' })
  })

  it('releases the key once the request succeeded, and not before', async () => {
    const { keys } = counting()
    let whileSending: string | undefined
    await sendWithIdempotencyKey(keys, transfer, async () => {
      whileSending = keys.keyFor(transfer)
    })
    expect(whileSending).toBe('key-1')
    // The same content entered again is a new request
    expect(keys.keyFor(transfer)).toBe('key-2')
  })

  it('uses one key for a lost answer and the resubmit, and a fresh one after', async () => {
    const { keys } = counting()
    const sent: string[] = []
    const send = vi
      .fn<(headers: Record<string, string>) => Promise<string>>()
      .mockImplementationOnce(async (headers) => {
        sent.push(headers[IDEMPOTENCY_KEY_HEADER])
        throw new TypeError('fetch failed')
      })
      .mockImplementation(async (headers) => {
        sent.push(headers[IDEMPOTENCY_KEY_HEADER])
        return 'created'
      })

    await expect(sendWithIdempotencyKey(keys, transfer, send)).rejects.toThrow(
      'fetch failed'
    )
    await sendWithIdempotencyKey(keys, transfer, send)
    await sendWithIdempotencyKey(keys, transfer, send)

    expect(sent).toEqual(['key-1', 'key-1', 'key-2'])
  })

  it('keeps the key through a step-up challenge and the retry after it', async () => {
    const { keys } = counting()
    const sent: string[] = []
    const send = vi
      .fn<(headers: Record<string, string>) => Promise<string>>()
      .mockImplementationOnce(async (headers) => {
        sent.push(headers[IDEMPOTENCY_KEY_HEADER])
        throw apiError(403, 'STEP_UP_REQUIRED')
      })
      .mockImplementation(async (headers) => {
        sent.push(headers[IDEMPOTENCY_KEY_HEADER])
        return 'created'
      })

    await expect(
      sendWithIdempotencyKey(keys, transfer, send)
    ).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
    await sendWithIdempotencyKey(keys, transfer, send)

    expect(sent).toEqual(['key-1', 'key-1'])
  })

  it('keeps the key while the first request is still in progress', async () => {
    const { keys } = counting()
    await expect(
      sendWithIdempotencyKey(keys, transfer, async () => {
        throw apiError(409, 'IDEMPOTENCY_IN_PROGRESS')
      })
    ).rejects.toThrow()
    expect(keys.keyFor(transfer)).toBe('key-1')
  })

  it.each(['IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_RESOURCE_CLOSED'])(
    'releases the key when the API answers %s',
    async (code) => {
      const { keys } = counting()
      await expect(
        sendWithIdempotencyKey(keys, transfer, async () => {
          throw apiError(409, code)
        })
      ).rejects.toMatchObject({ code })
      // The next submit can create a new resource
      expect(keys.keyFor(transfer)).toBe('key-2')
    }
  )

  it('keeps separate keys for a failed request and an edited one', async () => {
    const { keys } = counting()
    const edited = { ...transfer, amount: '300.00' }
    await expect(
      sendWithIdempotencyKey(keys, transfer, async () => {
        throw apiError(503)
      })
    ).rejects.toThrow()
    const send = vi.fn(async () => 'created')
    await sendWithIdempotencyKey(keys, edited, send)

    expect(send).toHaveBeenCalledWith({ 'Idempotency-Key': 'key-2' })
    expect(keys.keyFor(transfer)).toBe('key-1')
  })

  it('leaves the key of a newer request alone when an older answer arrives late', async () => {
    const { keys } = counting()
    let finishFirst!: () => void
    const first = sendWithIdempotencyKey(
      keys,
      transfer,
      () => new Promise<void>((resolve) => (finishFirst = resolve))
    )
    // The person gives up waiting; the form is reset and filled in again
    keys.release(transfer, 'key-1')
    let finishSecond!: () => void
    const second = sendWithIdempotencyKey(
      keys,
      transfer,
      () => new Promise<void>((resolve) => (finishSecond = resolve))
    )

    finishFirst()
    await first
    // The second request is still out, under its own key
    expect(keys.keyFor(transfer)).toBe('key-2')

    finishSecond()
    await second
    expect(keys.keyFor(transfer)).toBe('key-3')
  })
})
