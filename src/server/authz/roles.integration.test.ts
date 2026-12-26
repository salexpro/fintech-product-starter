import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import { userRoles } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { accessOf, rolesByUser, rolesOf, setRoles } from './roles'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

const set = (userId: string, roles: Parameters<typeof setRoles>[1]['roles']) =>
  withTx(t.db, (tx) => setRoles(tx, { userId, roles, grantedBy: 'admin_1' }))

describe('setRoles', () => {
  it('gives a user roles and says what changed', async () => {
    expect(await set('u_set', ['auditor', 'customer'])).toEqual({
      before: [],
      after: ['customer', 'auditor'],
    })
    expect(await rolesOf(t.db, 'u_set')).toEqual(['customer', 'auditor'])
  })

  it('replaces the set: adds what is new and removes what is gone', async () => {
    await set('u_replace', ['customer', 'auditor'])
    expect(await set('u_replace', ['auditor', 'ops_reviewer'])).toEqual({
      before: ['customer', 'auditor'],
      after: ['ops_reviewer', 'auditor'],
    })
    expect(await rolesOf(t.db, 'u_replace')).toEqual([
      'ops_reviewer',
      'auditor',
    ])
  })

  it('removes every role with an empty list', async () => {
    await set('u_empty', ['ops_admin'])
    await set('u_empty', [])
    expect(await rolesOf(t.db, 'u_empty')).toEqual([])
  })

  it('records who gave each role', async () => {
    await set('u_by', ['ops_admin'])
    const [row] = await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, 'u_by'))
    expect(row).toMatchObject({ role: 'ops_admin', grantedBy: 'admin_1' })
    expect(row.grantedAt).toBeInstanceOf(Date)
  })

  it('keeps the row of a role that stays', async () => {
    await set('u_keep', ['auditor'])
    const [before] = await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, 'u_keep'))
    await withTx(t.db, (tx) =>
      setRoles(tx, {
        userId: 'u_keep',
        roles: ['auditor', 'customer'],
        grantedBy: 'admin_2',
      })
    )
    const rows = await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, 'u_keep'))
    expect(rows.find((row) => row.role === 'auditor')).toEqual(before)
  })

  it('survives two first grants to one user at the same moment', async () => {
    const results = await Promise.all([
      set('u_race', ['auditor']),
      set('u_race', ['auditor']),
    ])
    expect(results.every((result) => result.after.includes('auditor'))).toBe(
      true
    )
    expect(await rolesOf(t.db, 'u_race')).toEqual(['auditor'])
  })
})

describe('reading roles', () => {
  it('gives an unknown user no roles and no permissions', async () => {
    expect(await accessOf(t.db, 'nobody')).toEqual({
      roles: [],
      permissions: [],
    })
  })

  it('works out permissions from the roles', async () => {
    await set('u_access', ['ops_admin'])
    expect(await accessOf(t.db, 'u_access')).toEqual({
      roles: ['ops_admin'],
      permissions: [
        'ops:console:access',
        'ops:users:read',
        'ops:roles:assign',
        'ops:customers:read',
        'ops:customers:freeze',
        'ops:customers:unfreeze',
        'ops:second-factor:remove',
        'ops:kyc:read',
        'ops:kyc:decide',
        'ops:kyb:read',
        'ops:kyb:decide',
        'ops:holds:read',
        'ops:holds:decide',
        'ops:travel-rule:read',
        'ops:travel-rule:decide',
        'ops:transfers:read',
        'ops:transfers:resolve',
        'ops:orders:read',
        'ops:orders:resolve',
        'ops:recon:read',
        'ops:recon:resolve',
        'ops:approvals:read',
        'ops:approvals:decide',
        'ops:limits:read',
        'ops:limits:change',
        'ops:outbox:read',
        'ops:outbox:manage',
        'ops:ledger:read',
        'ops:audit:read',
        'ops:alerts:read',
        'ops:alerts:take',
        'ops:integrations:read',
        'ops:integrations:manage',
      ],
    })
  })

  it('reads the roles of several users at once', async () => {
    await set('u_many_1', ['customer'])
    await set('u_many_2', ['ops_reviewer', 'auditor'])
    const roles = await rolesByUser(t.db, ['u_many_1', 'u_many_2', 'u_many_3'])
    expect(roles.get('u_many_1')).toEqual(['customer'])
    expect(roles.get('u_many_2')).toEqual(['ops_reviewer', 'auditor'])
    expect(roles.has('u_many_3')).toBe(false)
    expect(await rolesByUser(t.db, [])).toEqual(new Map())
  })
})

describe('user_roles in the database', () => {
  it('rejects a role the code does not know', async () => {
    const error = await pgError(
      t.db.execute(
        sql`INSERT INTO user_roles (user_id, role) VALUES ('u_bad', 'root')`
      )
    )
    expect(error.constraint).toBe('user_roles_role_check')
  })

  it('rejects the same role twice for one user', async () => {
    await set('u_twice', ['customer'])
    const error = await pgError(
      t.db.insert(userRoles).values({ userId: 'u_twice', role: 'customer' })
    )
    expect(error.code).toBe('23505')
  })
})
