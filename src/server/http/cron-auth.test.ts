import { describe, expect, it } from 'vitest'

import { assertCronCaller, bearerToken, sameSecret } from './cron-auth'
import { ApiProblem } from './problem'

// Long enough to pass the environment check, and plainly not a real one
const SECRET = 'test-only-cron-secret-0001'

const request = (authorization?: string) =>
  new Request('http://localhost:3000/api/cron/tick', {
    method: 'POST',
    headers: authorization === undefined ? {} : { authorization },
  })

const problemOf = (attempt: () => void) => {
  try {
    attempt()
  } catch (error) {
    expect(error).toBeInstanceOf(ApiProblem)
    return error as ApiProblem
  }
  throw new Error('Expected the caller to be refused')
}

describe('sameSecret', () => {
  it('is true for the same text and false for any other', () => {
    expect(sameSecret(SECRET, SECRET)).toBe(true)
    expect(sameSecret(`${SECRET}x`, SECRET)).toBe(false)
    expect(sameSecret(SECRET.slice(0, -1), SECRET)).toBe(false)
    expect(sameSecret(SECRET.toUpperCase(), SECRET)).toBe(false)
    expect(sameSecret('', SECRET)).toBe(false)
  })

  it('compares secrets of different lengths without throwing', () => {
    expect(() => sameSecret('a', 'a'.repeat(4_096))).not.toThrow()
  })
})

describe('bearerToken', () => {
  it('reads the token of a bearer header, whatever the case of the scheme', () => {
    for (const header of [`Bearer ${SECRET}`, `bearer ${SECRET}`]) {
      expect(bearerToken(new Headers({ authorization: header }))).toBe(SECRET)
    }
  })

  it.each([
    ['no header', undefined],
    ['an empty header', ''],
    ['the scheme alone', 'Bearer'],
    ['another scheme', `Basic ${SECRET}`],
    ['the token alone', SECRET],
    ['two tokens', `Bearer ${SECRET} ${SECRET}`],
  ])('gives null for %s', (_, header) => {
    expect(
      bearerToken(
        new Headers(header === undefined ? {} : { authorization: header })
      )
    ).toBeNull()
  })
})

describe('assertCronCaller', () => {
  it('lets the right secret through', () => {
    expect(() =>
      assertCronCaller(request(`Bearer ${SECRET}`), SECRET)
    ).not.toThrow()
  })

  it('answers 503 when the deployment has no secret, whatever is sent', () => {
    for (const header of [undefined, `Bearer ${SECRET}`, 'Bearer undefined']) {
      expect(
        problemOf(() => assertCronCaller(request(header), undefined))
      ).toMatchObject({ status: 503, code: 'CRON_NOT_CONFIGURED' })
    }
  })

  it('answers 503 for an empty secret too: empty is not a secret', () => {
    expect(
      problemOf(() => assertCronCaller(request('Bearer '), ''))
    ).toMatchObject({ status: 503, code: 'CRON_NOT_CONFIGURED' })
  })

  it.each([
    ['no header', undefined],
    ['a wrong secret', 'Bearer not-the-secret-at-all'],
    ['the secret with one more character', `Bearer ${SECRET}x`],
    ['the secret under another scheme', `Basic ${SECRET}`],
    ['the secret without a scheme', SECRET],
  ])('answers 401 for %s, with the same words each time', (_, header) => {
    const problem = problemOf(() => assertCronCaller(request(header), SECRET))
    expect(problem).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
    expect(problem.detail).toBe('Send the cron secret as a bearer token.')
    expect(problem.detail).not.toContain(SECRET)
  })
})
