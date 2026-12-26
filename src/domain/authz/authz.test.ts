import { describe, expect, it } from 'vitest'

import {
  can,
  isPermission,
  PERMISSIONS,
  permissionsFor,
  ROLE_PERMISSIONS,
  WRITE_PERMISSIONS,
  type Permission,
} from './permissions'
import { decideRoleChange } from './role-change'
import {
  isRole,
  normalizeRoles,
  ROLE_LABELS,
  ROLES,
  roleSetSchema,
  type Role,
} from './roles'

describe('roles', () => {
  it('knows the four roles and labels each one', () => {
    expect(ROLES).toEqual(['customer', 'ops_reviewer', 'ops_admin', 'auditor'])
    expect(Object.keys(ROLE_LABELS).sort()).toEqual([...ROLES].sort())
  })

  it('tells a role from anything else', () => {
    expect(isRole('ops_admin')).toBe(true)
    for (const value of ['admin', 'OPS_ADMIN', '', 1, null, undefined]) {
      expect(isRole(value)).toBe(false)
    }
  })

  it('puts a set of roles in one order without duplicates', () => {
    expect(normalizeRoles(['auditor', 'customer', 'auditor'])).toEqual([
      'customer',
      'auditor',
    ])
  })

  it('parses a role set and refuses unknown or repeated roles', () => {
    expect(roleSetSchema.parse(['ops_admin', 'customer'])).toEqual([
      'customer',
      'ops_admin',
    ])
    expect(roleSetSchema.parse([])).toEqual([])
    expect(roleSetSchema.safeParse(['root']).success).toBe(false)
    expect(roleSetSchema.safeParse(['auditor', 'auditor']).success).toBe(false)
  })
})

describe('the permission matrix', () => {
  // The whole matrix, spelled out. A change to ROLE_PERMISSIONS has to
  // change this table too, which is the point.
  const expected: Record<Permission, Record<Role, boolean>> = {
    'ops:console:access': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:users:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:roles:assign': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:customers:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    // One person is enough to stop money. Letting an account go on takes
    // an admin who asks, and somebody else who approves
    'ops:customers:freeze': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:customers:unfreeze': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:second-factor:remove': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:kyc:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:kyc:decide': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:kyb:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:kyb:decide': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:holds:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:holds:decide': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:approvals:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:approvals:decide': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:limits:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:limits:change': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:travel-rule:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:travel-rule:decide': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:transfers:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:transfers:resolve': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:orders:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:orders:resolve': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:recon:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:recon:resolve': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:outbox:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:outbox:manage': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
    'ops:ledger:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:audit:read': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: true,
    },
    'ops:alerts:read': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: true,
    },
    'ops:alerts:take': {
      customer: false,
      ops_reviewer: true,
      ops_admin: true,
      auditor: false,
    },
    'ops:integrations:read': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: true,
    },
    'ops:integrations:manage': {
      customer: false,
      ops_reviewer: false,
      ops_admin: true,
      auditor: false,
    },
  }

  it('covers every permission and every role', () => {
    expect(Object.keys(expected).sort()).toEqual([...PERMISSIONS].sort())
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLES].sort())
  })

  it.each(
    PERMISSIONS.flatMap((permission) =>
      ROLES.map((role) => [role, permission, expected[permission][role]])
    ) as [Role, Permission, boolean][]
  )('%s and %s: %s', (role, permission, allowed) => {
    expect(can([role], permission)).toBe(allowed)
  })

  it('lists only known permissions, each once per role', () => {
    for (const role of ROLES) {
      const held = ROLE_PERMISSIONS[role]
      expect(held.every(isPermission)).toBe(true)
      expect(new Set(held).size).toBe(held.length)
    }
  })

  it('gives a customer nothing in the ops console', () => {
    expect(permissionsFor(['customer'])).toEqual([])
  })

  it('never gives an auditor a permission that writes', () => {
    for (const permission of WRITE_PERMISSIONS) {
      expect(can(['auditor'], permission)).toBe(false)
    }
  })

  it('gives an auditor every permission that only reads', () => {
    for (const permission of PERMISSIONS) {
      expect(can(['auditor'], permission), permission).toBe(
        !WRITE_PERMISSIONS.includes(permission)
      )
    }
  })

  it('lists as a write every permission whose verb changes something', () => {
    // Reading and opening are the only verbs that change nothing. A new
    // verb has to be put on one side of this line on purpose.
    const reads = PERMISSIONS.filter((permission) =>
      /:(read|access)$/.test(permission)
    )
    expect([...WRITE_PERMISSIONS].sort()).toEqual(
      PERMISSIONS.filter((permission) => !reads.includes(permission)).sort()
    )
  })

  it('leaves the actions that move or return money, limits, and background work, to admins', () => {
    for (const permission of [
      'ops:transfers:resolve',
      'ops:orders:resolve',
      'ops:recon:resolve',
      'ops:limits:change',
      'ops:outbox:manage',
    ] as const) {
      expect(
        ROLES.filter((role) => can([role], permission)),
        permission
      ).toEqual(['ops_admin'])
    }
  })

  it('keeps the audit log from reviewers', () => {
    expect(can(['ops_reviewer'], 'ops:audit:read')).toBe(false)
    expect(
      ROLES.filter((role) => can([role], 'ops:audit:read')).sort()
    ).toEqual(['auditor', 'ops_admin'])
  })

  it('gives an admin everything a reviewer has', () => {
    for (const permission of ROLE_PERMISSIONS.ops_reviewer) {
      expect(can(['ops_admin'], permission)).toBe(true)
    }
  })

  it('adds up the permissions of several roles', () => {
    expect(permissionsFor(['customer', 'auditor'])).toEqual([
      'ops:console:access',
      'ops:users:read',
      'ops:customers:read',
      'ops:kyc:read',
      'ops:kyb:read',
      'ops:holds:read',
      'ops:travel-rule:read',
      'ops:transfers:read',
      'ops:orders:read',
      'ops:recon:read',
      'ops:approvals:read',
      'ops:limits:read',
      'ops:outbox:read',
      'ops:ledger:read',
      'ops:audit:read',
      'ops:alerts:read',
      'ops:integrations:read',
    ])
    expect(permissionsFor(['auditor', 'ops_admin'])).toEqual([...PERMISSIONS])
  })

  it('gives no roles no permissions', () => {
    expect(permissionsFor([])).toEqual([])
    expect(can([], 'ops:users:read')).toBe(false)
  })

  it('ignores a role it does not know', () => {
    expect(permissionsFor(['root' as Role])).toEqual([])
    expect(can(['root' as Role], 'ops:roles:assign')).toBe(false)
  })
})

describe('decideRoleChange', () => {
  it('says what a change adds and removes', () => {
    expect(
      decideRoleChange({
        actorId: 'admin',
        targetId: 'someone',
        current: ['customer', 'auditor'],
        next: ['ops_reviewer', 'auditor'],
      })
    ).toEqual({ allowed: true, added: ['ops_reviewer'], removed: ['customer'] })
  })

  it('allows a change that changes nothing', () => {
    expect(
      decideRoleChange({
        actorId: 'admin',
        targetId: 'someone',
        current: ['auditor'],
        next: ['auditor'],
      })
    ).toEqual({ allowed: true, added: [], removed: [] })
  })

  it('stops an admin from removing their own admin role', () => {
    expect(
      decideRoleChange({
        actorId: 'admin',
        targetId: 'admin',
        current: ['ops_admin'],
        next: ['auditor'],
      })
    ).toMatchObject({ allowed: false, code: 'ROLE_CHANGE_OWN_ADMIN' })
  })

  it('lets an admin change their other roles', () => {
    expect(
      decideRoleChange({
        actorId: 'admin',
        targetId: 'admin',
        current: ['ops_admin'],
        next: ['ops_admin', 'auditor'],
      })
    ).toEqual({ allowed: true, added: ['auditor'], removed: [] })
  })

  it('lets one admin remove the admin role of another', () => {
    expect(
      decideRoleChange({
        actorId: 'admin',
        targetId: 'other-admin',
        current: ['ops_admin'],
        next: [],
      })
    ).toEqual({ allowed: true, added: [], removed: ['ops_admin'] })
  })
})
