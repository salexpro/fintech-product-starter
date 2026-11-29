'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'
import { z } from 'zod'

import {
  Field,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StepUpButton,
} from '@acme/ui'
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

const NO_ROLE = 'none'
const formSchema = z.object({
  role: z.union([roleSchema, z.literal(NO_ROLE)], {
    error: 'Choose a role',
  }),
})

/** The one role the select can show for a user, if they hold exactly one. */
const singleRole = (roles: readonly Role[]) =>
  roles.length === 1 ? roles[0] : roles.length === 0 ? NO_ROLE : ''

/**
 * Changes the role of one user, behind a permission and step-up.
 *
 * It is the form flow in small: the choice is validated first, then the
 * person is asked to verify, then the request goes out, under one
 * idempotency key however often it has to be sent. The row shows the
 * new role only after the list has been read again from the server.
 */
export function RoleEditor({ user }: { user: UserWithRoles }) {
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<{ roles: Role[] }>())
  const [choice, setChoice] = useState<string>(singleRole(user.roles))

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
    submit: ({ role }) => {
      const request = { roles: role === NO_ROLE ? [] : [role] }
      return sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { path: { userId: user.id }, header },
          body: request,
        })
        return data
      })
    },
    onSuccess: async () => {
      // What the row shows next comes from the server, not from here
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: usersQueryKey }),
        queryClient.invalidateQueries({ queryKey: meQueryKey }),
      ])
    },
  })

  const busy = form.status === 'verifying' || form.status === 'submitting'
  const unchanged = choice === singleRole(user.roles)
  const fieldError = form.fieldErrors.role ?? form.fieldErrors.roles

  return (
    <form
      noValidate
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        void form.submit({ role: choice })
      }}
    >
      <div className="flex items-start gap-2">
        <Field
          className="w-40"
          error={
            fieldError ? <span role="alert">{fieldError}</span> : undefined
          }
        >
          <Select
            value={choice}
            onValueChange={(value) => {
              setChoice(value)
              form.reset()
            }}
            disabled={busy}
          >
            <SelectTrigger size="sm" aria-label={`Role of ${user.name}`}>
              <SelectValue placeholder="Choose a role" />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((role) => (
                <SelectItem key={role} value={role}>
                  {ROLE_LABELS[role]}
                </SelectItem>
              ))}
              <SelectItem value={NO_ROLE}>No role</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <StepUpButton
          type="submit"
          size="sm"
          variant="outline"
          verified={stepUpStore.has(scope)}
          verifying={form.status === 'verifying'}
          loading={form.status === 'submitting'}
          disabled={unchanged || choice === ''}
          aria-label={`Save the role of ${user.name}`}
        >
          Save
        </StepUpButton>
      </div>
      {form.formError && (
        <p role="alert" className="text-caption text-danger-100">
          {form.formError}
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {form.status === 'success' && `The role of ${user.name} was saved.`}
      </p>
    </form>
  )
}
