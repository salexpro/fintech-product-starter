import { describe, expect, it } from 'vitest'

import { PROBLEM_CODES } from '~lib/api/problem'
import { scanJourneyGates } from '~test/support/journey-gates'

import { problemsOf } from '../contract'
import { contracts } from './index'
import {
  customerRequiredProblem,
  ineligibleProblems,
  pageLimit,
} from './shared'

describe('the contracts of the app', () => {
  it('have unique operation ids and unique routes', () => {
    const ids = contracts.map((contract) => contract.operationId)
    const routes = contracts.map(
      (contract) => `${contract.method} ${contract.path}`
    )
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(routes).size).toBe(routes.length)
  })

  it('use only problem codes the client knows', () => {
    for (const contract of contracts) {
      for (const problem of problemsOf(contract)) {
        expect(PROBLEM_CODES).toContain(problem.code)
        expect(problem.status).toBeGreaterThanOrEqual(400)
      }
    }
  })

  it('limit the rate of every route that needs a session or the cron secret', () => {
    for (const contract of contracts) {
      if (contract.auth !== 'public') {
        expect(contract.rateLimit, contract.operationId).not.toBeNull()
      }
    }
  })

  it('keep the cron routes under /api/cron, and everything else out of it', () => {
    for (const contract of contracts) {
      expect(contract.path.startsWith('/api/cron/'), contract.operationId).toBe(
        contract.auth === 'cron'
      )
    }
  })

  it('ask for a key on every write that needs step-up, so the retry after verifying is safe', () => {
    for (const contract of contracts) {
      if (contract.stepUp) {
        expect(contract.idempotent, contract.operationId).toBe(true)
      }
    }
  })

  it('put every ops route behind a permission', () => {
    for (const contract of contracts) {
      if (contract.path.startsWith('/api/ops/')) {
        expect(contract.permission, contract.operationId).not.toBeNull()
      }
    }
  })

  it('leave staff who just got back into their account to look and to freeze, and nothing else', () => {
    const open = contracts
      .filter(({ path }) => path.startsWith('/api/ops/'))
      .filter((contract) =>
        problemsOf(contract).every(({ code }) => code !== 'RECOVERY_HOLD')
      )
    expect(
      open
        .filter(({ method }) => method !== 'GET')
        .map(({ operationId }) => operationId)
        .sort()
    ).toEqual(['freezeCustomer', 'searchOpsCustomers'])
    expect(open).toEqual(
      expect.arrayContaining(
        contracts.filter(
          ({ path, method }) => path.startsWith('/api/ops/') && method === 'GET'
        )
      )
    )
  })
})

describe("the refusal of another visitor's tour", () => {
  // The ops actions whose gate asks, in demo mode, that the caller's
  // browser holds the record's journey (needsSameTour), read from the
  // code
  const GATED = scanJourneyGates().operations

  it('is listed, as demo mode only, on each action that answers with it, and on no other route', () => {
    const listing = contracts.filter((contract) =>
      problemsOf(contract).some((problem) => problem.code === 'DEMO_OTHER_TOUR')
    )
    expect(listing.map((contract) => contract.operationId).sort()).toEqual(
      [...GATED].sort()
    )
    for (const contract of listing) {
      expect(
        problemsOf(contract).find(
          (problem) => problem.code === 'DEMO_OTHER_TOUR'
        ),
        contract.operationId
      ).toMatchObject({
        status: 403,
        description: expect.stringMatching(/^Demo mode only: /),
      })
    }
  })
})

describe('the problems a customer route shares', () => {
  it('answer 403 with a code the client knows', () => {
    for (const problem of [
      customerRequiredProblem,
      ...ineligibleProblems('withdraw'),
    ]) {
      expect(problem.status).toBe(403)
      expect(PROBLEM_CODES).toContain(problem.code)
      expect(problem.description).toMatch(/\.$/)
    }
    expect(customerRequiredProblem.code).toBe('CUSTOMER_REQUIRED')
  })

  it('list the second factor only for the action that needs one', () => {
    const codes = (action: Parameters<typeof ineligibleProblems>[0]) =>
      ineligibleProblems(action).map((problem) => problem.code)

    expect(codes('withdraw')).toEqual([
      'CUSTOMER_REQUIRED',
      'ACCOUNT_CLOSED',
      'ACCOUNT_RESTRICTED',
      'IDENTITY_NOT_VERIFIED',
      'IDENTITY_DECLINED',
      'SECOND_FACTOR_REQUIRED',
    ])
    for (const action of ['deposit', 'trade', 'convert'] as const) {
      expect(codes(action)).toEqual([
        'CUSTOMER_REQUIRED',
        'ACCOUNT_CLOSED',
        'ACCOUNT_RESTRICTED',
        'IDENTITY_NOT_VERIFIED',
        'IDENTITY_DECLINED',
      ])
    }
  })
})

describe('pageLimit', () => {
  const schema = pageLimit({ max: 50, fallback: 20 })

  it.each([
    ['1', 1],
    ['20', 20],
    ['50', 50],
    ['007', 7],
  ])('reads %s as %s', (text, number) => {
    expect(schema.parse(text)).toBe(number)
  })

  it('takes 20 when it is not given', () => {
    expect(schema.parse(undefined)).toBe(20)
  })

  it.each([
    '1e1',
    '0x10',
    '1.0',
    '1.5',
    '-1',
    '+1',
    ' ',
    '',
    '0',
    '51',
    'Infinity',
    'NaN',
    '10 ',
    '99999999999999999999',
  ])('refuses %j', (text) => {
    expect(schema.safeParse(text).success).toBe(false)
  })

  it('has no default when it has no fallback', () => {
    expect(pageLimit({ max: 100 }).parse(undefined)).toBeUndefined()
  })
})
