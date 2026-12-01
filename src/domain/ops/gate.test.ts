import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import {
  acceptsState,
  allowed,
  firstRefusal,
  gateOf,
  holdsPermission,
  isOwnRecord,
  needsAnotherPerson,
  needsPermission,
  needsState,
  refused,
  type GateAnswer,
} from './gate'

describe('the answer of a gate', () => {
  it('lets an action through with nothing else', () => {
    expect(allowed()).toEqual({ allowed: true })
  })

  it('refuses with a code and a sentence', () => {
    expect(refused('PARKED_ONLY', 'Only a parked transfer.')).toEqual({
      allowed: false,
      reason: 'PARKED_ONLY',
      message: 'Only a parked transfer.',
    })
  })
})

describe('firstRefusal', () => {
  const rule = (passes: boolean, reason: string) => ({
    passes,
    reason,
    message: `Refused by ${reason.toLowerCase()}.`,
  })

  it('allows when every rule passes, and when there is none', () => {
    expect(firstRefusal([rule(true, 'A'), rule(true, 'B')])).toEqual({
      allowed: true,
    })
    expect(firstRefusal([])).toEqual({ allowed: true })
  })

  it('answers with the first rule that does not pass, in the order given', () => {
    expect(
      firstRefusal([rule(true, 'A'), rule(false, 'B'), rule(false, 'C')])
    ).toEqual({ allowed: false, reason: 'B', message: 'Refused by b.' })
  })
})

describe('gateOf', () => {
  it('asks once for each action, and keys the answers by action', () => {
    const asked: string[] = []
    const gate = gateOf(['retry', 'fail'] as const, (action) => {
      asked.push(action)
      return action === 'retry' ? allowed() : refused('NO', 'No.')
    })
    expect(asked).toEqual(['retry', 'fail'])
    expect(gate).toEqual({
      retry: { allowed: true },
      fail: { allowed: false, reason: 'NO', message: 'No.' },
    })
  })
})

describe('the shared rules', () => {
  it('reads a permission from what the roles allow', () => {
    const admin = permissionsFor(['ops_admin'])
    const reviewer = permissionsFor(['ops_reviewer'])
    expect(holdsPermission(admin, 'ops:transfers:resolve')).toBe(true)
    expect(holdsPermission(reviewer, 'ops:transfers:resolve')).toBe(false)
    expect(holdsPermission([], 'ops:transfers:read')).toBe(false)
  })

  it('accepts only the states listed', () => {
    expect(acceptsState('parked', ['parked'])).toBe(true)
    expect(acceptsState('settled', ['parked'])).toBe(false)
    expect(acceptsState('parked', [])).toBe(false)
  })

  it('knows a record of the person who would act', () => {
    expect(isOwnRecord('user_1', 'user_1')).toBe(true)
    expect(isOwnRecord('user_1', 'user_2')).toBe(false)
    // A record with no user behind its customer belongs to nobody here
    expect(isOwnRecord('user_1', null)).toBe(false)
    expect(isOwnRecord('user_1', undefined)).toBe(false)
  })

  it('makes each check a rule with its own code and sentence', () => {
    const gate = (input: {
      roles: Parameters<typeof permissionsFor>[0]
      state: 'parked' | 'settled'
      own: boolean
    }): GateAnswer =>
      firstRefusal([
        needsState(
          { state: input.state, accepted: ['parked'] },
          'NOT_PARKED',
          'Only a parked transfer can be resolved.'
        ),
        needsPermission(
          {
            permissions: permissionsFor(input.roles),
            permission: 'ops:transfers:resolve',
          },
          'NOT_PERMITTED',
          'Your role cannot resolve transfers.'
        ),
        needsAnotherPerson(
          { actorId: 'user_1', ownerUserId: input.own ? 'user_1' : 'user_2' },
          'OWN_RECORD',
          'This is your own account.'
        ),
      ])

    expect(gate({ roles: ['ops_admin'], state: 'parked', own: false })).toEqual(
      { allowed: true }
    )
    expect(
      gate({ roles: ['auditor'], state: 'settled', own: true })
    ).toMatchObject({ reason: 'NOT_PARKED' })
    expect(
      gate({ roles: ['ops_reviewer'], state: 'parked', own: true })
    ).toMatchObject({ reason: 'NOT_PERMITTED' })
    expect(
      gate({ roles: ['ops_admin'], state: 'parked', own: true })
    ).toMatchObject({
      reason: 'OWN_RECORD',
      message: 'This is your own account.',
    })
  })
})
