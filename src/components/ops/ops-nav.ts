import type { Permission } from '~domain/authz/permissions'

/**
 * The screens of the ops console, in groups, each with the permission
 * that reads it. The nav shows a link only to the roles that hold its
 * permission, and a group only when one of its links shows. The page
 * checks the same permission on the server.
 *
 * An area adds its screen here, with the page under src/app/(ops)/ops.
 */
export interface OpsNavLink {
  href: string
  label: string
  permission: Permission
}

export interface OpsNavGroup {
  label: string
  links: readonly OpsNavLink[]
}

export const OPS_NAV: readonly OpsNavGroup[] = [
  {
    label: 'Queues',
    links: [
      {
        href: '/ops/kyc',
        label: 'Identity reviews',
        permission: 'ops:kyc:read',
      },
      {
        href: '/ops/kyb',
        label: 'Business reviews',
        permission: 'ops:kyb:read',
      },
      { href: '/ops/holds', label: 'Holds', permission: 'ops:holds:read' },
      {
        href: '/ops/travel-rule',
        label: 'Travel Rule',
        permission: 'ops:travel-rule:read',
      },
      {
        href: '/ops/approvals',
        label: 'Approvals',
        permission: 'ops:approvals:read',
      },
      {
        href: '/ops/transfers',
        label: 'Transfers',
        permission: 'ops:transfers:read',
      },
      {
        href: '/ops/reconciliation',
        label: 'Reconciliation',
        permission: 'ops:recon:read',
      },
    ],
  },
  {
    label: 'Records',
    links: [
      {
        href: '/ops/customers',
        label: 'Customers',
        permission: 'ops:customers:read',
      },
      { href: '/ops/orders', label: 'Orders', permission: 'ops:orders:read' },
      // Conversions are read with the orders permission: one area, two lists
      {
        href: '/ops/conversions',
        label: 'Conversions',
        permission: 'ops:orders:read',
      },
    ],
  },
  {
    label: 'System',
    links: [
      { href: '/ops/alerts', label: 'Alerts', permission: 'ops:alerts:read' },
      { href: '/ops/outbox', label: 'Outbox', permission: 'ops:outbox:read' },
      { href: '/ops/ledger', label: 'Ledger', permission: 'ops:ledger:read' },
      { href: '/ops/audit', label: 'Audit log', permission: 'ops:audit:read' },
    ],
  },
  {
    label: 'Admin',
    links: [
      { href: '/ops/users', label: 'Users', permission: 'ops:users:read' },
      {
        href: '/ops/integrations',
        label: 'Integrations',
        permission: 'ops:integrations:read',
      },
    ],
  },
]

/** The groups and links a person with these permissions may open. */
export function opsNavFor(
  permissions: readonly Permission[],
  nav: readonly OpsNavGroup[] = OPS_NAV
): OpsNavGroup[] {
  return nav.flatMap((group) => {
    const links = group.links.filter((link) =>
      permissions.includes(link.permission)
    )
    return links.length > 0 ? [{ label: group.label, links }] : []
  })
}
