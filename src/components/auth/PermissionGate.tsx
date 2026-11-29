'use client'

import type { ReactNode } from 'react'

import type { Permission } from '~domain/authz/permissions'

import { useMe } from './use-me'

export interface PermissionGateProps {
  /** The permission the content needs. */
  permission: Permission
  children: ReactNode
  /** Shown instead, when the person lacks the permission. Nothing by default. */
  fallback?: ReactNode
}

/**
 * Shows its children to people who hold a permission.
 *
 * It is a convenience, not a control. It hides a button a person could
 * not use anyway, so they are not offered a dead end. The server checks
 * the permission again on the request itself, and a person who gets
 * past this gate by editing the page is refused there.
 *
 * It fails closed: while the permissions are unknown, or could not be
 * loaded, it shows the fallback.
 */
export function PermissionGate({
  permission,
  children,
  fallback = null,
}: PermissionGateProps) {
  const { data } = useMe()
  return data?.permissions.includes(permission) ? children : fallback
}
