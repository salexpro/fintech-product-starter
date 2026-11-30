import { describe, expect, it, vi } from 'vitest'

import {
  handleWriteConflict,
  STALE_COPY_MESSAGE,
  writeConflictOf,
  type WriteConflict,
} from './conflict'
import { ApiError } from './errors'

const apiError = (status: number, code: string, detail?: string) =>
  new ApiError(status, {
    type: 'about:blank',
    title: 'Conflict',
    status,
    code,
    ...(detail ? { detail } : {}),
  })

const stale = apiError(
  409,
  'STALE_RECORD',
  'This changed since you loaded it. Reload and try again.'
)
const decided = apiError(
  409,
  'HOLD_DECIDED',
  'This hold was released already. A hold is decided once.'
)

describe('writeConflictOf', () => {
  it('reads a stale copy, with words for the person', () => {
    expect(writeConflictOf(stale)).toEqual({
      kind: 'stale',
      message: STALE_COPY_MESSAGE,
    })
    expect(
      writeConflictOf(stale, { staleMessage: 'Someone got there first.' })
    ).toEqual({ kind: 'stale', message: 'Someone got there first.' })
  })

  it('reads a business rule, with the code and the reason the server gave', () => {
    expect(writeConflictOf(decided)).toEqual({
      kind: 'business',
      code: 'HOLD_DECIDED',
      message: 'This hold was released already. A hold is decided once.',
    })
    expect(writeConflictOf(apiError(409, 'ROLE_CHANGE_OWN_ADMIN'))).toEqual({
      kind: 'business',
      code: 'ROLE_CHANGE_OWN_ADMIN',
      message: 'Conflict',
    })
  })

  it.each([
    'IDEMPOTENCY_CONFLICT',
    'IDEMPOTENCY_IN_PROGRESS',
    'IDEMPOTENCY_RESOURCE_CLOSED',
  ])('leaves %s alone: it is about the key, not the record', (code) => {
    expect(writeConflictOf(apiError(409, code))).toBeNull()
  })

  it.each<[string, unknown]>([
    ['a refusal of the role', apiError(403, 'FORBIDDEN')],
    ['a request for step-up', apiError(403, 'STEP_UP_REQUIRED')],
    ['a validation error', apiError(422, 'VALIDATION_FAILED')],
    ['a server error', apiError(500, 'INTERNAL_ERROR')],
    ['STALE_RECORD with another status', apiError(400, 'STALE_RECORD')],
    ['no connection', new TypeError('Failed to fetch')],
    ['anything else', new Error('boom')],
    ['nothing', undefined],
  ])('leaves %s alone', (_, error) => {
    expect(writeConflictOf(error)).toBeNull()
  })
})

describe('handleWriteConflict', () => {
  it('loads the record again before telling the person about a stale copy', async () => {
    const order: string[] = []
    const refetch = vi.fn(async () => {
      order.push('refetch')
    })
    const tell = vi.fn((conflict: WriteConflict) => {
      order.push(`tell ${conflict.kind}`)
    })

    const conflict = await handleWriteConflict(stale, { refetch, tell })

    expect(conflict).toEqual({ kind: 'stale', message: STALE_COPY_MESSAGE })
    expect(order).toEqual(['refetch', 'tell stale'])
  })

  it('tells a business rule as it is, and loads nothing again', async () => {
    const refetch = vi.fn(async () => {})
    const tell = vi.fn()

    const conflict = await handleWriteConflict(decided, { refetch, tell })

    expect(conflict?.kind).toBe('business')
    expect(tell).toHaveBeenCalledWith(conflict)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('leaves any other failure to the caller', async () => {
    const refetch = vi.fn(async () => {})
    const tell = vi.fn()

    expect(
      await handleWriteConflict(apiError(503, 'SERVICE_UNAVAILABLE'), {
        refetch,
        tell,
      })
    ).toBeNull()
    expect(refetch).not.toHaveBeenCalled()
    expect(tell).not.toHaveBeenCalled()
  })
})
