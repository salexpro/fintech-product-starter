'use client'

import { useQuery } from '@tanstack/react-query'
import { ShieldCheck, ShieldOff } from 'lucide-react'

import { Badge, ContentState, Skeleton } from '@acme/ui'
import { ROLE_LABELS } from '~domain/authz/roles'
import { PermissionGate } from '~components/auth/PermissionGate'
import { errorMessage } from '~lib/api/errors'

import { RoleEditor } from './RoleEditor'
import { usersQueryOptions } from './users-query'

const cell = 'px-4 py-3 align-top'
const heading =
  'px-4 py-2.5 text-left text-caption font-medium whitespace-nowrap text-fg-muted'

/**
 * Users and their roles, read through the typed client. People who may
 * assign roles get an editor in each row. Everyone else sees the same
 * table without it, and the server would refuse them anyway.
 */
export function UsersTable() {
  const users = useQuery(usersQueryOptions)
  const rows = users.data?.users ?? []

  return (
    <ContentState
      status={
        users.isPending
          ? 'loading'
          : users.isError
            ? 'error'
            : rows.length === 0
              ? 'empty'
              : 'ready'
      }
      minHeight="16rem"
      loadingLabel="Loading users"
      loading={
        <div className="flex flex-col gap-3 p-4">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      }
      error={{
        title: 'The users did not load',
        description: errorMessage(users.error, 'Try again in a moment.'),
        onRetry: () => void users.refetch(),
      }}
      empty={{
        title: 'No users yet',
        description: 'Run pnpm db:seed to add the demo personas.',
      }}
    >
      {/* Positioned, so that the hidden helpers inside the table (labels
          for screen readers, the native select behind each role list)
          scroll with it and do not widen the page */}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-xl border-collapse text-body-sm">
          <caption className="sr-only">Users and the roles they hold</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className={heading}>
                User
              </th>
              <th scope="col" className={heading}>
                Second factor
              </th>
              <th scope="col" className={heading}>
                Roles
              </th>
              <PermissionGate permission="ops:roles:assign">
                <th scope="col" className={heading}>
                  Change role
                </th>
              </PermissionGate>
            </tr>
          </thead>
          <tbody>
            {rows.map((user) => (
              <tr
                key={user.id}
                className="border-b border-border last:border-b-0"
              >
                <th scope="row" className={`${cell} text-left font-normal`}>
                  <span className="block font-medium text-fg">{user.name}</span>
                  <span className="block text-fg-muted">{user.email}</span>
                </th>
                <td className={cell}>
                  {user.twoFactorEnabled ? (
                    <Badge tone="success" size="sm">
                      <ShieldCheck aria-hidden />
                      On
                    </Badge>
                  ) : (
                    <Badge tone="neutral" size="sm">
                      <ShieldOff aria-hidden />
                      Off
                    </Badge>
                  )}
                </td>
                <td className={cell}>
                  {user.roles.length > 0 ? (
                    <span className="flex flex-wrap gap-1">
                      {user.roles.map((role) => (
                        <Badge key={role} tone="brand" size="sm">
                          {ROLE_LABELS[role]}
                        </Badge>
                      ))}
                    </span>
                  ) : (
                    <span className="text-fg-subtle">None</span>
                  )}
                </td>
                <PermissionGate permission="ops:roles:assign">
                  <td className={cell}>
                    {/* A new row state gets a new editor */}
                    <RoleEditor key={user.roles.join()} user={user} />
                  </td>
                </PermissionGate>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ContentState>
  )
}
