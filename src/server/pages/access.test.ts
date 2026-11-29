import { describe, expect, it, vi } from 'vitest'

import { EnvError } from '~lib/env'
import { AuthNotConfiguredError } from '~server/auth/adapter'
import type { Db } from '~server/db/client'
import { createMemoryAuth } from '~test/support/memory-auth'

import { resolvePageAccess, type PageAccessDeps } from './access'

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
// The roles come from the database. Here they come from a table.
const roles = new Map<string, string[]>()
vi.mock('~server/authz/roles', () => ({
  accessOf: async (_db: unknown, userId: string) => {
    const held = roles.get(userId) ?? []
    return {
      roles: held,
      permissions: held.includes('ops_admin') ? ['ops:console:access'] : [],
    }
  },
}))

const deps = (patch: Partial<PageAccessDeps> = {}) => {
  const memory = createMemoryAuth()
  return {
    memory,
    deps: {
      databaseConfigured: true,
      auth: () => memory.adapter,
      db: () => ({}) as Db,
      ...patch,
    } satisfies PageAccessDeps,
  }
}

describe('resolvePageAccess', () => {
  it('says not configured without a database, and touches nothing', async () => {
    const auth = vi.fn()
    const db = vi.fn()
    expect(
      await resolvePageAccess(new Headers(), {
        databaseConfigured: false,
        auth,
        db,
      })
    ).toEqual({ status: 'not_configured' })
    expect(auth).not.toHaveBeenCalled()
    expect(db).not.toHaveBeenCalled()
  })

  it('says signed out without a session', async () => {
    expect(await resolvePageAccess(new Headers(), deps().deps)).toEqual({
      status: 'signed_out',
    })
  })

  it('returns the viewer with roles and permissions', async () => {
    const { memory, deps: given } = deps()
    const user = memory.addUser({ name: 'Morgan Diaz' })
    roles.set(user.id, ['ops_admin'])
    const { headers } = memory.signIn(user.id)

    expect(await resolvePageAccess(headers, given)).toMatchObject({
      status: 'ready',
      session: { user: { id: user.id, name: 'Morgan Diaz' } },
      credentialKind: 'session',
      roles: ['ops_admin'],
      permissions: ['ops:console:access'],
    })
  })

  it('says not configured when the provider is a stub', async () => {
    const { deps: given } = deps({
      auth: () => {
        throw new AuthNotConfiguredError('auth0', 'getSession')
      },
    })
    expect(await resolvePageAccess(new Headers(), given)).toEqual({
      status: 'not_configured',
    })
  })

  it('says not configured when a setting is missing', async () => {
    const { deps: given } = deps({
      auth: () => {
        throw new EnvError('AUTH_SECRET is not set')
      },
    })
    expect(await resolvePageAccess(new Headers(), given)).toEqual({
      status: 'not_configured',
    })
  })

  it('says unavailable when the database does not answer', async () => {
    const { deps: given } = deps({
      auth: () => {
        throw Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })
      },
    })
    expect(await resolvePageAccess(new Headers(), given)).toEqual({
      status: 'unavailable',
    })
  })

  it('lets a bug be a bug', async () => {
    const { deps: given } = deps({
      auth: () => {
        throw new TypeError('undefined is not a function')
      },
    })
    await expect(resolvePageAccess(new Headers(), given)).rejects.toThrow(
      TypeError
    )
  })
})
