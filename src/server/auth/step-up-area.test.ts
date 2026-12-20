import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { STEP_UP_SCOPES } from '~domain/step-up/policy'

import { stepUpActorType } from './step-up-area'

describe('whose action a step-up scope guards', () => {
  it('is staff for the scopes of the console, by name or not', () => {
    // The last three carry no "ops:" in their name, and guard the
    // console's integrations all the same
    for (const scope of [
      'ops:hold:release',
      'ops:role:assign',
      'ops:outbox:switch',
      'ops:transfer:resolve',
      'ops:order:resolve',
      'ops:outbox:requeue',
      'api_key:create',
      'api_key:rotate',
      'webhook:manage',
    ] as const) {
      expect(stepUpActorType(scope), scope).toBe('operator')
    }
  })

  it("is a customer for the scopes of the customer's own app", () => {
    for (const scope of [
      'withdrawal:create',
      'destination:add',
      'security:change',
    ] as const) {
      expect(stepUpActorType(scope), scope).toBe('user')
    }
  })

  it('puts every scope on one side', () => {
    expect(
      STEP_UP_SCOPES.map(stepUpActorType).filter(
        (side) => side !== 'operator' && side !== 'user'
      )
    ).toEqual([])
  })
})
