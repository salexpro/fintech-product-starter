import { describe, expect, it } from 'vitest'

import { isEvidenceFresh, STEP_UP_SCOPES } from '~domain/step-up/policy'
import type { Executor } from '~server/db/client'
import {
  describeAuthAdapter,
  describeUnwiredAuthAdapter,
} from '~test/contracts/auth-adapter'
import { createMemoryAuth } from '~test/support/memory-auth'

import {
  AUTH0_STEP_UP_REQUEST,
  createAuth0Adapter,
  credentialKindFromAuth0,
  stepUpEvidenceFromAuth0,
} from './auth0'
import {
  clerkReverificationFor,
  createClerkAdapter,
  credentialKindFromClerk,
  stepUpEvidenceFromClerk,
} from './clerk'

describeUnwiredAuthAdapter('auth0', createAuth0Adapter)
describeUnwiredAuthAdapter('clerk', createClerkAdapter)

// The in-memory adapter the other tests build on keeps the contract too
describeAuthAdapter('in memory', () => {
  const memory = createMemoryAuth()
  return {
    adapter: memory.adapter,
    db: {} as Executor,
    async signIn({ secondFactor, userId }) {
      const id =
        userId ?? memory.addUser(secondFactor ? { totpCode: '123456' } : {}).id
      return {
        userId: id,
        headers: memory.signIn(id).headers,
        validProof: () => ({ method: 'totp', code: '123456' }),
        wrongProof: { method: 'totp', code: '654321' },
      }
    },
  }
})

const now = new Date('2026-01-01T12:00:00Z')
const seconds = (date: Date) => Math.floor(date.getTime() / 1000)

describe('stepUpEvidenceFromAuth0', () => {
  it('reads a second factor and its time from amr and auth_time', () => {
    expect(
      stepUpEvidenceFromAuth0({
        sid: 'sess_1',
        amr: ['pwd', 'mfa'],
        auth_time: seconds(now),
      })
    ).toEqual({
      method: 'provider',
      verifiedAt: now,
      reference: `auth0:sess_1:${seconds(now)}`,
    })
  })

  it('is null without mfa in amr', () => {
    for (const amr of [['pwd'], [], undefined, 'mfa', { mfa: true }]) {
      expect(
        stepUpEvidenceFromAuth0({ amr, auth_time: seconds(now) })
      ).toBeNull()
    }
  })

  it('is null without a usable auth_time', () => {
    for (const auth_time of [undefined, null, '1767268800', 0, -1, 1.5, NaN]) {
      expect(stepUpEvidenceFromAuth0({ amr: ['mfa'], auth_time })).toBeNull()
    }
  })

  it('leaves the reference out when there is no session id', () => {
    expect(
      stepUpEvidenceFromAuth0({ amr: ['mfa'], auth_time: seconds(now) })
    ).toEqual({ method: 'provider', verifiedAt: now })
  })

  it('gives evidence that is too old to become a grant once the window has passed', () => {
    const evidence = stepUpEvidenceFromAuth0({
      amr: ['mfa'],
      auth_time: seconds(now) - 601,
    })
    expect(isEvidenceFresh('security:change', evidence!.verifiedAt, now)).toBe(
      false
    )
  })

  it('asks Auth0 for a second factor and a new authentication', () => {
    expect(AUTH0_STEP_UP_REQUEST.max_age).toBe(0)
    expect(AUTH0_STEP_UP_REQUEST.acr_values).toMatch(/multi-factor$/)
  })
})

describe('credentialKindFromAuth0', () => {
  it('treats a machine-to-machine token as an API key', () => {
    expect(credentialKindFromAuth0({ gty: 'client-credentials' })).toBe(
      'api_key'
    )
    expect(credentialKindFromAuth0({ sub: 'abc123@clients' })).toBe('api_key')
  })

  it('treats a user token as a session', () => {
    expect(credentialKindFromAuth0({ sub: 'auth0|6501' })).toBe('session')
    expect(credentialKindFromAuth0({})).toBe('session')
  })
})

describe('stepUpEvidenceFromClerk', () => {
  it('reads the age of the second factor from fva', () => {
    expect(
      stepUpEvidenceFromClerk({ sid: 'sess_1', fva: [40, 0] }, now)
    ).toEqual({
      method: 'provider',
      // "0 minutes" is read as up to one minute ago
      verifiedAt: new Date('2026-01-01T11:59:00Z'),
      reference: `clerk:sess_1:${Math.floor(new Date('2026-01-01T11:59:00Z').getTime() / 60_000)}`,
    })
  })

  it('never makes the verification look newer than it is', () => {
    for (const age of [0, 1, 4, 9]) {
      const evidence = stepUpEvidenceFromClerk({ fva: [0, age] }, now)
      const youngest = now.getTime() - age * 60_000
      expect(evidence!.verifiedAt.getTime()).toBeLessThan(youngest)
    }
  })

  it('is null when the second factor was never checked', () => {
    expect(stepUpEvidenceFromClerk({ fva: [3, -1] }, now)).toBeNull()
  })

  it('is null for a claim of another shape', () => {
    for (const fva of [
      undefined,
      null,
      [1],
      [1, 2, 3],
      ['1', '2'],
      [1, 1.5],
      5,
    ]) {
      expect(stepUpEvidenceFromClerk({ fva }, now)).toBeNull()
    }
  })
})

describe('clerkReverificationFor', () => {
  it('asks for a second factor within the window of the scope', () => {
    expect(clerkReverificationFor('withdrawal:create')).toEqual({
      level: 'second_factor',
      afterMinutes: 5,
    })
    expect(clerkReverificationFor('ops:role:assign')).toEqual({
      level: 'second_factor',
      afterMinutes: 10,
    })
  })

  it('has an answer for every scope', () => {
    for (const scope of STEP_UP_SCOPES) {
      expect(clerkReverificationFor(scope).afterMinutes).toBeGreaterThan(0)
    }
  })
})

describe('credentialKindFromClerk', () => {
  it('lets only a session token count as a session', () => {
    expect(credentialKindFromClerk('session_token')).toBe('session')
    for (const type of ['api_key', 'm2m_token', 'oauth_token'] as const) {
      expect(credentialKindFromClerk(type)).toBe('api_key')
    }
  })
})
