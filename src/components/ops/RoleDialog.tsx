'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'
import { z } from 'zod'

import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  StepUpButton,
} from '@acme/ui'
import { meQueryKey, useMe } from '~components/auth/use-me'
import { Notice } from '~components/ops/record/parts'
import {
  normalizeRoles,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLES,
  roleSchema,
  type Role,
} from '~domain/authz/roles'
import { api } from '~lib/api/client'
import { isStaleRecord } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import type { UserWithRoles } from '~lib/api/types'
import { stepUpStore } from '~lib/auth/step-up-store'
import { useStepUpForm } from '~lib/auth/use-step-up-form'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

import { usersQueryKey } from './users-query'

const ROUTE = '/api/ops/v1/users/{userId}/roles'
const scope = stepUpScopeFor(ROUTE, 'post')

const formSchema = z.object({
  roles: z.array(roleSchema, { error: 'Choose the roles' }),
})

/** What a save sends: the roles to hold, and the ones the person saw. */
type RoleChange = { roles: Role[]; expectedRoles: Role[] }

interface RoleFormProps {
  user: UserWithRoles
  onCancel: () => void
  /**
   * Called once the server has answered. A change that waits for a second
   * person passes its request, and nothing has changed then.
   */
  onSaved: (approvalId: string | null) => void
}

/**
 * Changes the roles of one user, in a dialog, behind a permission and
 * step-up. It opens on what the user holds now, each time.
 *
 * It is the form flow in small: the choice is validated first, then the
 * person is asked to verify, then the request goes out, under one
 * idempotency key however often it has to be sent. The table shows the
 * new roles only after the list has been read again from the server.
 *
 * Giving a staff role to someone with no second factor is allowed, and
 * said: they can open the console, and every action that asks for a
 * code stays closed to them.
 */
export function RoleDialog({
  user,
  open,
  onOpenChange,
  onSaved,
}: {
  /** Whose roles. The last one stays while the dialog closes. */
  user: UserWithRoles | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: RoleFormProps['onSaved']
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {user && (
          <RoleForm
            user={user}
            onCancel={() => onOpenChange(false)}
            onSaved={(approvalId) => {
              onSaved(approvalId)
              onOpenChange(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function RoleForm({ user, onCancel, onSaved }: RoleFormProps) {
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<RoleChange>())
  // The roles as this dialog shows them. A save sends the whole set, and the
  // server refuses it when the user holds others by now, or a role that
  // somebody else took away would come back
  const [shown, setShown] = useState<Role[]>(() => normalizeRoles(user.roles))
  const [chosen, setChosen] = useState<Role[]>(shown)
  const [hasChanged, setHasChanged] = useState(false)
  const [isSaved, setIsSaved] = useState(false)
  const held = normalizeRoles(user.roles)
  // After a save the list brings what this very dialog has changed
  if (!isSaved && held.join() !== shown.join()) {
    setShown(held)
    setChosen(held)
    setHasChanged(true)
  }
  const changeTo = (roles: Role[]): RoleChange => ({
    roles,
    expectedRoles: shown,
  })

  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const me = useMe()
  const form = useStepUpForm({
    schema: formSchema,
    scope,
    // While the kill switch is on the server asks for no grant, so the
    // form does not ask for a code either
    enforced: me.data?.stepUpEnforced ?? true,
    asksFor: ({ roles }) => ({
      request: { params: { userId: user.id }, body: { ...changeTo(roles) } },
      approval: {
        title: 'Change roles',
        facts: [
          { label: 'Person', value: user.name },
          {
            label: 'Roles',
            value: roles.map((role) => ROLE_LABELS[role]).join(', ') || 'None',
          },
        ],
      },
    }),
    submit: async ({ roles }) => {
      const request = changeTo(roles)
      try {
        return await sendWithIdempotencyKey(keys, request, async (header) => {
          const { data } = await api.POST(ROUTE, {
            params: { path: { userId: user.id }, header },
            body: request,
          })
          return data
        })
      } catch (error) {
        // The list brings the roles of now, and this dialog takes them on
        if (isStaleRecord(error)) {
          void queryClient.invalidateQueries({ queryKey: usersQueryKey })
        }
        throw error
      }
    },
    onSuccess: async (answer) => {
      setIsSaved(true)
      onSaved(answer?.approvalId ?? null)
      // As after any action of the console (OpsAction): all that is kept is old
      await queryClient.invalidateQueries({ refetchType: 'none' })
      // What the row shows next comes from the server, not from here
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: usersQueryKey }),
        queryClient.invalidateQueries({ queryKey: meQueryKey }),
      ])
    },
  })

  const busy = form.status === 'verifying' || form.status === 'submitting'
  // A staff role they do not hold yet, for someone with no second
  // factor: the console's actions that ask for a code stay closed to them.
  // While the kill switch is on nothing asks for a code, and the
  // console's own banner says so: the warning would not be true then
  const staffWithoutCode =
    (me.data?.stepUpEnforced ?? true) &&
    !user.twoFactorEnabled &&
    chosen.some((role) => role !== 'customer' && !user.roles.includes(role))
  const losesAccount =
    user.roles.includes('customer') && !chosen.includes('customer')
  const unchanged = chosen.join() === shown.join()
  const fieldError = form.fieldErrors.roles

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void form.submit({ roles: chosen })
      }}
    >
      <DialogHeader>
        <DialogTitle>Roles of {user.name}</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {user.email}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        <Field
          error={
            fieldError ? <span role="alert">{fieldError}</span> : undefined
          }
        >
          <fieldset
            disabled={busy}
            className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
          >
            <legend className="sr-only">Roles of {user.name}</legend>
            {ROLES.map((role) => (
              <Checkbox
                key={role}
                label={ROLE_LABELS[role]}
                description={ROLE_DESCRIPTIONS[role]}
                checked={chosen.includes(role)}
                onCheckedChange={(checked) => {
                  setChosen((current) =>
                    normalizeRoles(
                      checked === true
                        ? [...current, role]
                        : current.filter((each) => each !== role)
                    )
                  )
                  form.reset()
                }}
              />
            ))}
          </fieldset>
        </Field>
        {losesAccount && (
          <Notice tone="warning">
            Without the customer role {user.name} cannot open their account. The
            money in it stays theirs.
          </Notice>
        )}
        {staffWithoutCode && (
          <Notice tone="warning">
            {user.name} has no second factor. The actions that ask for a code
            stay closed to them until they set one up.
          </Notice>
        )}
        {hasChanged && !busy && (
          <Notice tone="warning">
            Somebody else changed the roles of {user.name} meanwhile. These are
            the ones of now.
          </Notice>
        )}
        {form.formError && (
          <p role="alert" className="text-body-sm text-danger-100">
            {form.formError}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <StepUpButton
          type="submit"
          verified={stepUpStore.has(scope)}
          verifying={form.status === 'verifying'}
          loading={form.status === 'submitting'}
          disabled={unchanged}
        >
          Save roles
        </StepUpButton>
      </DialogFooter>
    </form>
  )
}
