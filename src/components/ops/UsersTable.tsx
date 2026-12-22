'use client'

import { useQuery } from '@tanstack/react-query'
import { ShieldCheck, ShieldOff } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'

import { Badge, ContentState, Skeleton } from '@acme/ui'
import { ROLE_LABELS } from '~domain/authz/roles'
import { PermissionGate } from '~components/auth/PermissionGate'
import { errorMessage } from '~lib/api/errors'
import type { UserWithRoles } from '~lib/api/types'

import { RoleEditor } from './RoleEditor'
import { TEXT_LINK } from './text-link'
import { usersQueryOptions } from './users-query'

const cell = 'px-4 py-3 align-top'
const heading =
  'px-4 py-2.5 text-left text-caption font-medium whitespace-nowrap text-fg-muted'

/** Whether the user has a second factor, as a badge. */
function SecondFactor({ on }: { on: boolean }) {
  return on ? (
    <Badge tone="success" size="sm">
      <ShieldCheck aria-hidden />
      On
    </Badge>
  ) : (
    <Badge tone="neutral" size="sm">
      <ShieldOff aria-hidden />
      Off
    </Badge>
  )
}

/** The roles a user holds, as badges, or None. */
function RoleBadges({ roles }: { roles: UserWithRoles['roles'] }) {
  return roles.length > 0 ? (
    <span className="flex flex-wrap gap-1">
      {roles.map((role) => (
        <Badge key={role} tone="brand" size="sm">
          {ROLE_LABELS[role]}
        </Badge>
      ))}
    </span>
  ) : (
    <span className="text-fg-subtle">None</span>
  )
}

/**
 * Users and their roles, read through the typed client. People who may
 * assign roles get an editor for each user. Everyone else sees the same
 * list without it, and the server would refuse them anyway.
 *
 * Below the small breakpoint each user is a card: four columns and the
 * editor do not fit a phone. From the small breakpoint up it is a table.
 * Only one of the two is shown, so a screen reader meets each user once.
 */
export function UsersTable() {
  const users = useQuery(usersQueryOptions)
  const rows = users.data?.users ?? []
  // Whose roles were saved last, said where people see it. The row's
  // own editor is replaced when its roles change, so it cannot say so.
  const [saved, setSaved] = useState<{
    name: string
    /** The request, when the change waits for a second person. */
    approvalId: string | null
  } | null>(null)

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
      {/* Always there, so a screen reader hears the words when they come */}
      <p
        role="status"
        className={
          !saved
            ? 'sr-only'
            : saved.approvalId
              ? 'border-b border-border bg-surface-muted px-4 py-2.5 text-body-sm text-fg'
              : 'border-b border-border bg-success-10 px-4 py-2.5 text-body-sm text-success-100'
        }
      >
        {saved &&
          (saved.approvalId ? (
            <>
              Sent for approval. The roles of {saved.name} have not changed, and
              wait for a second person.{' '}
              <Link
                href={`/ops/approvals/${saved.approvalId}`}
                className={TEXT_LINK}
              >
                Open the request
              </Link>
            </>
          ) : (
            `The roles of ${saved.name} were saved.`
          ))}
      </p>
      <ul
        aria-label="Users and the roles they hold"
        className="flex flex-col sm:hidden"
      >
        {rows.map((user) => (
          <li
            key={user.id}
            className="flex flex-col gap-3 border-b border-border p-4 text-body-sm last:border-b-0"
          >
            <div className="min-w-0">
              <p className="font-medium break-words text-fg">{user.name}</p>
              <p className="break-words text-fg-muted">{user.email}</p>
            </div>
            <dl className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <dt className="text-caption text-fg-muted">Second factor</dt>
                <dd>
                  <SecondFactor on={user.twoFactorEnabled} />
                </dd>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <dt className="text-caption text-fg-muted">Roles</dt>
                <dd>
                  <RoleBadges roles={user.roles} />
                </dd>
              </div>
            </dl>
            <PermissionGate permission="ops:roles:assign">
              {/* A new row state gets a new editor */}
              <RoleEditor
                key={user.roles.join()}
                user={user}
                onSaved={(approvalId) =>
                  setSaved({ name: user.name, approvalId })
                }
              />
            </PermissionGate>
          </li>
        ))}
      </ul>
      {/* Positioned, so that the hidden helpers inside the table (labels
          for screen readers, the native select behind each role list)
          scroll with it and do not widen the page */}
      <div className="relative hidden overflow-x-auto sm:block">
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
                  Change roles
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
                  <SecondFactor on={user.twoFactorEnabled} />
                </td>
                <td className={cell}>
                  <RoleBadges roles={user.roles} />
                </td>
                <PermissionGate permission="ops:roles:assign">
                  <td className={cell}>
                    {/* A new row state gets a new editor */}
                    <RoleEditor
                      key={user.roles.join()}
                      user={user}
                      onSaved={(approvalId) =>
                        setSaved({ name: user.name, approvalId })
                      }
                    />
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
