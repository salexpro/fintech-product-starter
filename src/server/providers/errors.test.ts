import { describe, expect, it } from 'vitest'

import {
  classifyProviderError,
  isRetryable,
  PROVIDER_ERROR_CODES,
  ProviderError,
} from './errors'

const withCode = (code: string, message = 'socket hang up') =>
  Object.assign(new Error(message), { code })

describe('ProviderError', () => {
  it('carries a stable code and whether to try again', () => {
    const error = new ProviderError({
      code: PROVIDER_ERROR_CODES.rejected,
      retryable: false,
      message: 'The bank returned the transfer',
      provider: 'rails',
    })
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({
      name: 'ProviderError',
      code: 'PROVIDER_REJECTED',
      retryable: false,
      provider: 'rails',
      message: 'The bank returned the transfer',
    })
  })

  it('uses the code as its message when it has no other', () => {
    expect(
      new ProviderError({ code: 'ADDRESS_NOT_ALLOWED', retryable: false })
        .message
    ).toBe('ADDRESS_NOT_ALLOWED')
  })

  it('keeps what caused it', () => {
    const cause = new Error('500 from upstream')
    expect(
      new ProviderError({
        code: PROVIDER_ERROR_CODES.unavailable,
        retryable: true,
        cause,
      }).cause
    ).toBe(cause)
  })

  it.each(['rejected', 'The bank said no', '', 'provider-rejected'])(
    'refuses %j as a code',
    (code) => {
      expect(() => new ProviderError({ code, retryable: false })).toThrow(
        RangeError
      )
    }
  )
})

describe('classifyProviderError', () => {
  it('takes a ProviderError at its word', () => {
    expect(
      classifyProviderError(
        new ProviderError({
          code: 'KYC_DOCUMENT_UNREADABLE',
          retryable: false,
          message: 'Blurred photo',
        })
      )
    ).toEqual({
      code: 'KYC_DOCUMENT_UNREADABLE',
      retryable: false,
      message: 'Blurred photo',
    })
  })

  it('finds a ProviderError wrapped as the cause of another error', () => {
    const inner = new ProviderError({
      code: PROVIDER_ERROR_CODES.rejected,
      retryable: false,
    })
    const outer = new Error('submit failed', { cause: inner })
    expect(classifyProviderError(outer)).toMatchObject({
      code: 'PROVIDER_REJECTED',
      retryable: false,
    })
  })

  it.each([
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EPIPE',
    'EAI_AGAIN',
    'UND_ERR_SOCKET',
  ])('reads %s as an outage worth another try', (code) => {
    expect(classifyProviderError(withCode(code))).toEqual({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
      message: 'socket hang up',
    })
  })

  it.each([
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT',
  ])('reads %s as a timeout worth another try', (code) => {
    expect(classifyProviderError(withCode(code))).toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      retryable: true,
    })
  })

  it('reads an aborted request and a signal timeout as a timeout', () => {
    for (const name of ['AbortError', 'TimeoutError']) {
      expect(
        classifyProviderError(new DOMException('The operation timed out', name))
      ).toMatchObject({ code: 'PROVIDER_TIMEOUT', retryable: true })
    }
  })

  it('looks through the cause of a failed fetch', () => {
    const failed = new TypeError('fetch failed', {
      cause: withCode('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:9'),
    })
    expect(classifyProviderError(failed)).toEqual({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
      message: 'fetch failed',
    })
  })

  it('retries what it does not understand, under a code that says so', () => {
    for (const thrown of [
      new Error('Cannot read properties of undefined'),
      withCode('SOMETHING_ELSE'),
      'a string',
      null,
      undefined,
      { status: 500 },
    ]) {
      expect(classifyProviderError(thrown)).toMatchObject({
        code: 'PROVIDER_UNKNOWN',
        retryable: true,
      })
    }
  })

  it('keeps the message short enough to store', () => {
    const long = new Error('x'.repeat(2_000))
    expect(classifyProviderError(long).message).toHaveLength(500)
  })

  it('stops on a chain of causes that loops', () => {
    const first = new Error('first')
    const second = new Error('second', { cause: first })
    first.cause = second
    expect(classifyProviderError(first).code).toBe('PROVIDER_UNKNOWN')
  })
})

describe('isRetryable', () => {
  it('follows the classification', () => {
    expect(
      isRetryable(
        new ProviderError({ code: 'PROVIDER_REJECTED', retryable: false })
      )
    ).toBe(false)
    expect(isRetryable(withCode('ECONNRESET'))).toBe(true)
    expect(isRetryable(new Error('who knows'))).toBe(true)
  })
})
