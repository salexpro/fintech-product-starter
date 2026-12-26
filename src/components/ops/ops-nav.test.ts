import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'

import { OPS_NAV, opsNavFor } from './ops-nav'

const linksOf = (role: Role) =>
  opsNavFor(permissionsFor([role])).flatMap((group) =>
    group.links.map((link) => link.label)
  )

describe('the ops nav', () => {
  it('has the groups of the console, in order', () => {
    expect(OPS_NAV.map((group) => group.label)).toEqual([
      'Queues',
      'Records',
      'System',
      'Admin',
    ])
    expect(
      OPS_NAV.map((group) => group.links.map((link) => link.href))
    ).toEqual([
      [
        '/ops/kyc',
        '/ops/kyb',
        '/ops/holds',
        '/ops/travel-rule',
        '/ops/approvals',
        '/ops/transfers',
        '/ops/reconciliation',
      ],
      ['/ops/customers', '/ops/orders', '/ops/conversions'],
      ['/ops/alerts', '/ops/outbox', '/ops/ledger', '/ops/audit'],
      ['/ops/users', '/ops/integrations'],
    ])
  })

  it('links only to pages that exist, so no link is a dead end', () => {
    for (const { href } of OPS_NAV.flatMap((group) => group.links)) {
      const page = new URL(`../../app/(ops)${href}/page.tsx`, import.meta.url)
      expect(existsSync(page), href).toBe(true)
    }
  })

  it('opens each screen with a permission that only reads', () => {
    for (const { permission } of OPS_NAV.flatMap((group) => group.links)) {
      expect(permission).toMatch(/:read$/)
    }
  })

  it('shows each role the screens it may read', () => {
    const all = OPS_NAV.flatMap((group) =>
      group.links.map((link) => link.label)
    )
    expect(linksOf('ops_admin')).toEqual(all)
    expect(linksOf('auditor')).toEqual(all)
    // Neither the log of what staff did nor other systems' access is a
    // reviewer's work
    expect(linksOf('ops_reviewer')).toEqual(
      all.filter((label) => label !== 'Audit log' && label !== 'Integrations')
    )
    expect(linksOf('customer')).toEqual([])
  })

  it('drops a group with no link for the person', () => {
    expect(
      opsNavFor(['ops:holds:read', 'ops:users:read']).map((group) => [
        group.label,
        group.links.map((link) => link.label),
      ])
    ).toEqual([
      ['Queues', ['Holds']],
      ['Admin', ['Users']],
    ])
  })
})
