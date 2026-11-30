import { describe, expect, it } from 'vitest'

import { INELIGIBLE_REASONS } from '~domain/eligibility/capabilities'

import { parseProblem, PROBLEM_CODES } from './problem'

describe('PROBLEM_CODES', () => {
  it('lists every code once, in capitals', () => {
    expect(new Set(PROBLEM_CODES).size).toBe(PROBLEM_CODES.length)
    for (const code of PROBLEM_CODES) expect(code).toMatch(/^[A-Z][A-Z_]+$/)
  })

  it('includes the codes of idempotency and step-up', () => {
    expect(PROBLEM_CODES).toContain('IDEMPOTENCY_CONFLICT')
    expect(PROBLEM_CODES).toContain('STEP_UP_REQUIRED')
  })

  it('includes every reason a customer can be refused for', () => {
    for (const reason of INELIGIBLE_REASONS) {
      expect(PROBLEM_CODES).toContain(reason)
    }
    expect(PROBLEM_CODES).toContain('CUSTOMER_REQUIRED')
  })

  it('includes the code of a deployment without a cron secret', () => {
    expect(PROBLEM_CODES).toContain('CRON_NOT_CONFIGURED')
  })
})

describe('parseProblem', () => {
  it('reads a problem document', () => {
    expect(
      parseProblem({
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        code: 'STEP_UP_REQUIRED',
        detail: 'Verify to continue.',
        requestId: 'req_1',
        scope: 'security:change',
      })
    ).toEqual({
      type: 'about:blank',
      title: 'Forbidden',
      status: 403,
      code: 'STEP_UP_REQUIRED',
      detail: 'Verify to continue.',
      requestId: 'req_1',
      scope: 'security:change',
    })
  })

  it('keeps well-formed field errors and drops the rest', () => {
    const problem = parseProblem({
      status: 422,
      code: 'VALIDATION_FAILED',
      errors: [
        { path: 'roles.0', message: 'Unknown role' },
        { path: 3, message: 'no' },
        'nonsense',
        { path: 'email' },
      ],
    })
    expect(problem?.errors).toEqual([
      { path: 'roles.0', message: 'Unknown role' },
    ])
  })

  it('fills in a type and title when they are missing', () => {
    expect(parseProblem({ status: 500, code: 'INTERNAL_ERROR' })).toEqual({
      type: 'about:blank',
      title: '',
      status: 500,
      code: 'INTERNAL_ERROR',
    })
  })

  it('ignores fields of the wrong type and fields it does not know', () => {
    expect(
      parseProblem({
        status: 429,
        code: 'RATE_LIMITED',
        retryAfterSeconds: 'soon',
        detail: 42,
        stack: 'at handler',
      })
    ).toEqual({
      type: 'about:blank',
      title: '',
      status: 429,
      code: 'RATE_LIMITED',
    })
  })

  it.each([
    null,
    undefined,
    'Bad gateway',
    42,
    [],
    {},
    { status: 500 },
    { code: 'X' },
    { status: '500', code: 'X' },
  ])('returns null for %j', (body) => {
    expect(parseProblem(body)).toBeNull()
  })
})
