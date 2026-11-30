import { describe, expect, it } from 'vitest'

import {
  ApiError,
  apiErrorFrom,
  errorMessage,
  fieldErrorsOf,
  isApiError,
  isStaleRecord,
  isUnauthenticated,
  stepUpScopeOf,
} from './errors'
import { PROBLEM_CONTENT_TYPE, type Problem } from './problem'

const problem = (patch: Partial<Problem> = {}): Problem => ({
  type: 'about:blank',
  title: 'Unprocessable Content',
  status: 422,
  code: 'VALIDATION_FAILED',
  ...patch,
})

const response = (
  status: number,
  body: unknown,
  type = PROBLEM_CONTENT_TYPE,
  headers: Record<string, string> = {}
) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': type, ...headers },
  })

describe('apiErrorFrom', () => {
  it('reads the problem document of a failed response', async () => {
    const error = await apiErrorFrom(
      response(
        422,
        problem({
          detail: 'The request is not valid.',
          requestId: 'req_1',
          errors: [{ path: 'roles.0', message: 'Unknown role' }],
        })
      )
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      name: 'ApiError',
      status: 422,
      code: 'VALIDATION_FAILED',
      message: 'The request is not valid.',
      requestId: 'req_1',
      fieldErrors: { 'roles.0': 'Unknown role' },
    })
  })

  it('leaves the response readable for whoever comes next', async () => {
    const failed = response(403, problem({ status: 403, code: 'FORBIDDEN' }))
    await apiErrorFrom(failed)
    expect(await failed.json()).toMatchObject({ code: 'FORBIDDEN' })
  })

  it('copes with an error page that is not a problem document', async () => {
    const error = await apiErrorFrom(
      response(502, '<html>Bad gateway</html>', 'text/html', {
        'x-request-id': 'req_edge',
      })
    )
    expect(error).toMatchObject({
      status: 502,
      code: 'HTTP_502',
      problem: null,
      requestId: 'req_edge',
      fieldErrors: {},
    })
    expect(error.message).toBe('Request failed (502)')
  })

  it('copes with JSON that is not a problem, and with broken JSON', async () => {
    expect(
      await apiErrorFrom(response(500, { oops: true }, 'application/json'))
    ).toMatchObject({ code: 'HTTP_500', problem: null })
    expect(
      await apiErrorFrom(response(500, '{"status":', 'application/json'))
    ).toMatchObject({ code: 'HTTP_500', problem: null })
  })

  it('carries the wait the server asks for', async () => {
    const error = await apiErrorFrom(
      response(
        429,
        problem({ status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 12 })
      )
    )
    expect(error.retryAfterSeconds).toBe(12)
  })
})

describe('fieldErrorsOf', () => {
  it('keeps the first message of each field', () => {
    expect(
      fieldErrorsOf(
        problem({
          errors: [
            { path: 'amount', message: 'Must be more than zero' },
            { path: 'amount', message: 'Too many decimals' },
            { path: 'destination.iban', message: 'Not a valid IBAN' },
          ],
        })
      )
    ).toEqual({
      amount: 'Must be more than zero',
      'destination.iban': 'Not a valid IBAN',
    })
  })

  it('leaves out an error that belongs to the whole request', () => {
    expect(
      fieldErrorsOf(
        problem({ errors: [{ path: '', message: 'Expected an object' }] })
      )
    ).toEqual({})
  })

  it('is empty without errors or without a problem', () => {
    expect(fieldErrorsOf(problem())).toEqual({})
    expect(fieldErrorsOf(null)).toEqual({})
  })
})

describe('stepUpScopeOf', () => {
  const challenge = (patch: Partial<Problem> = {}) =>
    new ApiError(
      patch.status ?? 403,
      problem({
        status: 403,
        code: 'STEP_UP_REQUIRED',
        scope: 'security:change',
        ...patch,
      })
    )

  it('reads the scope of a challenge', () => {
    expect(stepUpScopeOf(challenge())).toBe('security:change')
  })

  it('needs the status and the code together', () => {
    expect(stepUpScopeOf(challenge({ status: 200 }))).toBeNull()
    expect(stepUpScopeOf(challenge({ code: 'FORBIDDEN' }))).toBeNull()
  })

  it('ignores a scope this build does not know', () => {
    expect(stepUpScopeOf(challenge({ scope: 'everything' }))).toBeNull()
    expect(stepUpScopeOf(challenge({ scope: undefined }))).toBeNull()
  })

  it('ignores anything that is not an ApiError', () => {
    expect(
      stepUpScopeOf({
        status: 403,
        code: 'STEP_UP_REQUIRED',
        problem: { scope: 'security:change' },
      })
    ).toBeNull()
    expect(stepUpScopeOf(new Error('STEP_UP_REQUIRED'))).toBeNull()
    expect(stepUpScopeOf(null)).toBeNull()
  })
})

describe('telling errors apart', () => {
  it('knows an ApiError and a signed-out one', () => {
    const signedOut = new ApiError(
      401,
      problem({ status: 401, code: 'UNAUTHENTICATED' })
    )
    expect(isApiError(signedOut)).toBe(true)
    expect(isUnauthenticated(signedOut)).toBe(true)
    expect(isUnauthenticated(new ApiError(403, problem()))).toBe(false)
    expect(isApiError(new Error('nope'))).toBe(false)
  })

  it('knows a record that changed under the caller from every other 409', () => {
    const stale = new ApiError(
      409,
      problem({ status: 409, code: 'STALE_RECORD' })
    )
    expect(isStaleRecord(stale)).toBe(true)

    // A key that was reused and a refusal of the record itself are
    // conflicts too, and reloading helps with neither
    for (const code of ['IDEMPOTENCY_CONFLICT', 'ROLE_CHANGE_OWN_ADMIN']) {
      expect(
        isStaleRecord(new ApiError(409, problem({ status: 409, code })))
      ).toBe(false)
    }
    // The code alone, under another status, is not it
    expect(
      isStaleRecord(new ApiError(500, problem({ code: 'STALE_RECORD' })))
    ).toBe(false)
    expect(isStaleRecord(new Error('STALE_RECORD'))).toBe(false)
  })
})

describe('errorMessage', () => {
  it('shows what the server wrote for the person', () => {
    expect(
      errorMessage(new ApiError(409, problem({ detail: 'Ask another admin.' })))
    ).toBe('Ask another admin.')
  })

  it('shows the fallback for a server error without a message', () => {
    expect(errorMessage(new ApiError(502, null), 'Try later.')).toBe(
      'Try later.'
    )
  })

  it('says so when the network is down', () => {
    expect(errorMessage(new TypeError('Failed to fetch'))).toMatch(
      /No connection/
    )
  })

  it('never shows what an unknown error says', () => {
    expect(errorMessage(new Error('ECONNRESET at socket.js:12'))).toBe(
      'That did not go through. Try again.'
    )
    expect(errorMessage('boom', 'Nope.')).toBe('Nope.')
  })
})
