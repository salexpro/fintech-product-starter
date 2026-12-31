'use client'

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { Badge, Button, DataTable, type DataTableColumn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { useMe } from '~components/auth/use-me'
import { ROLE_LABELS } from '~domain/authz/roles'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import type { UserWithRoles } from '~lib/api/types'

import { RoleDialog } from './RoleDialog'
import { TEXT_LINK } from './text-link'
import { usersQueryOptions } from './users-query'

const isStaff = ({ roles }: UserWithRoles) =>
  roles.some((role) => role !== 'customer')

/** The roles a user holds. Those of staff stand out: they open the console. */
function RoleBadges({ roles }: Pick<UserWithRoles, 'roles'>) {
  if (roles.length === 0) {
    return <span className="text-fg-muted">No role</span>
  }
  return (
    <span className="flex flex-wrap gap-1">
      {roles.map((role) => (
        <Badge
          key={role}
          tone={role === 'customer' ? 'neutral' : 'brand'}
          size="sm"
        >
          {ROLE_LABELS[role]}
        </Badge>
      ))}
    </span>
  )
}

/** Whether they have a second factor. For staff without one it is a warning. */
function SecondFactor({ user }: { user: UserWithRoles }) {
  if (user.twoFactorEnabled) return 'On'
  return isStaff(user) ? (
    <Badge tone="warning" size="sm">
      Off
    </Badge>
  ) : (
    <span className="text-fg-muted">Off</span>
  )
}

const COLUMNS: DataTableColumn<UserWithRoles>[] = [
  { id: 'name', header: 'User', width: '12rem', cell: (user) => user.name },
  {
    id: 'email',
    header: 'Email',
    grow: true,
    onSmall: 'line',
    cell: (user) => user.email,
  },
  {
    id: 'roles',
    header: 'Roles',
    width: '14rem',
    cell: (user) => <RoleBadges roles={user.roles} />,
  },
  {
    id: 'second',
    header: 'Second factor',
    width: '8rem',
    cell: (user) => <SecondFactor user={user} />,
  },
]

/**
 * Users and their roles, read through the typed client. People who may
 * assign roles get a button on each row, which opens the roles of that user
 * in a dialog. Everyone else sees the same table without it, and the server
 * would refuse them anyway.
 */
export function UsersTable() {
  const users = useQuery(usersQueryOptions)
  const { data: me } = useMe()
  const mayAssign = me?.permissions.includes('ops:roles:assign') ?? false
  const [editing, setEditing] = useState<UserWithRoles | null>(null)
  const [open, setOpen] = useState(false)
  // Whose roles were saved last, said over the table: the dialog is gone
  const [saved, setSaved] = useState<{
    name: string
    /** The request, when the change waits for a second person. */
    approvalId: string | null
  } | null>(null)

  const columns: DataTableColumn<UserWithRoles>[] = mayAssign
    ? [
        ...COLUMNS,
        {
          id: 'change',
          header: 'Change',
          align: 'end',
          width: '7.5rem',
          onSmall: 'aside',
          cell: (user) => (
            <Button
              size="sm"
              variant="ghost"
              // Its words end where those of the column's head do
              className="-mr-3"
              aria-label={`Change the roles of ${user.name}`}
              onClick={() => {
                setSaved(null)
                setEditing(user)
                setOpen(true)
              }}
            >
              Change
            </Button>
          ),
        },
      ]
    : COLUMNS

  return (
    <>
      {/* Always there, so a screen reader hears the words when they come */}
      <p
        role="status"
        className={
          !saved
            ? 'sr-only'
            : saved.approvalId
              ? 'border-b border-border bg-surface-muted px-4 py-3 text-body-sm text-fg'
              : 'border-b border-border bg-success-10 px-4 py-3 text-body-sm text-success-100'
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
      <DataTable
        columns={columns}
        rows={users.data?.users}
        rowKey={(user) => user.id}
        loading={users.isPending}
        error={
          showsLoadError(users)
            ? {
                title: 'The users did not load',
                description: errorMessage(
                  users.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void users.refetch(),
              }
            : null
        }
        caption="Users and the roles they hold, by name"
        empty={{
          title: 'No users yet',
          description: 'Somebody shows up here once they can sign in.',
        }}
      />
      <RoleDialog
        user={editing}
        open={open}
        onOpenChange={setOpen}
        onSaved={(approvalId) =>
          editing && setSaved({ name: editing.name, approvalId })
        }
      />
    </>
  )
}
