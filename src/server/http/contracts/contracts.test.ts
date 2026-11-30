import { describe, expect, it } from 'vitest'

import { PROBLEM_CODES } from '~lib/api/problem'

import { problemsOf } from '../contract'
import { contracts } from './index'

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
})
