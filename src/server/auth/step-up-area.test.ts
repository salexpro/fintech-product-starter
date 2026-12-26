import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { STEP_UP_SCOPES } from '~domain/step-up/policy'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'

import { stepUpActorType } from './step-up-area'

const staff = ['ops:console:access'] as const
const customer = [] as const

describe('whose action a step-up scope guards', () => {
  it('is staff for the scopes of the console, by name or not, when staff ask', () => {
    // The last three carry no "ops:" in their name, and guard the
    // console's integrations all the same
    for (const scope of [
      'ops:hold:release',
      'ops:role:assign',
      'ops:outbox:switch',
      'ops:transfer:resolve',
      'ops:order:resolve',
      'ops:outbox:requeue',
      'ops:travel-rule:approve',
      'api_key:create',
      'api_key:rotate',
      'webhook:manage',
    ] as const) {
      expect(stepUpActorType(scope, staff), scope).toBe('operator')
    }
  })

  it("is a customer for the scopes of the customer's own app, for staff too", () => {
    for (const scope of [
      'withdrawal:create',
      'destination:add',
      'security:change',
      'passkey:add',
    ] as const) {
      expect(stepUpActorType(scope, customer), scope).toBe('user')
      expect(stepUpActorType(scope, staff), scope).toBe('user')
    }
  })

  it('never makes staff of someone who cannot open the console, whatever scope they name', () => {
    for (const scope of STEP_UP_SCOPES) {
      expect(stepUpActorType(scope, customer), scope).toBe('user')
    }
  })

  it('has a route for every scope, so none falls on a side by default', () => {
    const asked = new Set(
      Object.values(stepUpRoutes).flatMap(
        (methods) => Object.values(methods) as string[]
      )
    )
    expect(STEP_UP_SCOPES.filter((scope) => !asked.has(scope))).toEqual([])
  })
})
