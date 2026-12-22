'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'
import { z } from 'zod'

import { Checkbox, Field, StepUpButton } from '@acme/ui'
import { ROLE_LABELS, ROLES, roleSchema, type Role } from '~domain/authz/roles'
import { meQueryKey, useMe } from '~components/auth/use-me'
import { api } from '~lib/api/client'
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

/** The roles in the order of ROLES, so two sets compare as lists. */
const inOrder = (roles: readonly Role[]) =>
  ROLES.filter((role) => roles.includes(role))

/**
 * Changes the roles of one user, behind a permission and step-up.
 *
 * It is the form flow in small: the choice is validated first, then the
 * person is asked to verify, then the request goes out, under one
 * idempotency key however often it has to be sent. The row shows the
 * new roles only after the list has been read again from the server.
 *
 * Giving a staff role to someone with no second factor is allowed, and
 * said: they can open the console, and every action that asks for a
 * code stays closed to them.
 */
export function RoleEditor({
  user,
  onSaved,
}: {
  user: UserWithRoles
  /**
   * Called once a save went through. The row gets a new editor when
   * its roles change, so the page says "saved" where it outlives it. A
   * change that waits for a second person passes its request.
   */
  onSaved?: (approvalId: string | null) => void
}) {
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<{ roles: Role[] }>())
  // Every role the user holds, ticked: a save sends the whole set
  const [chosen, setChosen] = useState<Role[]>(inOrder(user.roles))

  // The last answer was a request for a second person, not a change
  const [asked, setAsked] = useState(false)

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
    submit: ({ roles }) => {
      const request = { roles }
      return sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { path: { userId: user.id }, header },
          body: request,
        })
        return data
      })
    },
    onSuccess: async (answer) => {
      onSaved?.(answer?.approvalId ?? null)
      setAsked(Boolean(answer?.approvalId))
      // Asked for, and not given: the boxes show what the user has
      if (answer?.approvalId) setChosen(inOrder(user.roles))
      // What the row shows next comes from the server, not from here
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: usersQueryKey }),
        queryClient.invalidateQueries({ queryKey: meQueryKey }),
      ])
    },
  })

  const busy = form.status === 'verifying' || form.status === 'submitting'
  // A staff role they do not hold yet, for someone with no second
  // factor: the console's actions that ask for a code stay closed to them
  // While the kill switch is on nothing asks for a code, and the
  // console's own banner says so: the warning would not be true then
  const staffWithoutCode =
    (me.data?.stepUpEnforced ?? true) &&
    !user.twoFactorEnabled &&
    chosen.some((role) => role !== 'customer' && !user.roles.includes(role))
  const unchanged = inOrder(chosen).join() === inOrder(user.roles).join()
  const fieldError = form.fieldErrors.roles

  return (
    <form
      noValidate
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        void form.submit({ roles: chosen })
      }}
    >
      <div className="flex items-start gap-2">
        <Field
          className="w-44"
          error={
            fieldError ? <span role="alert">{fieldError}</span> : undefined
          }
        >
          <fieldset
            disabled={busy}
            className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0"
          >
            <legend className="sr-only">Roles of {user.name}</legend>
            {ROLES.map((role) => (
              <Checkbox
                key={role}
                label={ROLE_LABELS[role]}
                checked={chosen.includes(role)}
                onCheckedChange={(checked) => {
                  setChosen((current) =>
                    inOrder(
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
        <StepUpButton
          type="submit"
          size="sm"
          variant="outline"
          verified={stepUpStore.has(scope)}
          verifying={form.status === 'verifying'}
          loading={form.status === 'submitting'}
          disabled={unchanged}
          aria-label={`Save the roles of ${user.name}`}
        >
          Save
        </StepUpButton>
      </div>
      {staffWithoutCode && (
        <p className="max-w-xs text-caption text-warning-100">
          {user.name} has no second factor. The actions that ask for a code stay
          closed to them until they set one up.
        </p>
      )}
      {form.formError && (
        <p role="alert" className="text-caption text-danger-100">
          {form.formError}
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {form.status === 'success' &&
          (asked
            ? `Sent for approval. The roles of ${user.name} have not changed.`
            : `The roles of ${user.name} were saved.`)}
      </p>
    </form>
  )
}
