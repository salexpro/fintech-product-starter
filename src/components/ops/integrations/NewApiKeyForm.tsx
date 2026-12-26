'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'
import { z } from 'zod'

import {
  Checkbox,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StepUpButton,
} from '@acme/ui'
import {
  API_KEY_LIFETIMES,
  API_KEY_NAME_MAX,
  API_KEY_SCOPE_LABELS,
  API_KEY_SCOPES,
  type ApiKeyScope,
} from '~domain/integrations/api-keys'
import { useMe } from '~components/auth/use-me'
import { api } from '~lib/api/client'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { stepUpStore } from '~lib/auth/step-up-store'
import { useStepUpForm } from '~lib/auth/use-step-up-form'
import { stepUpScopeFor } from '~lib/auth/with-step-up'
import { siteConfig } from '~lib/site'

import { keyListsKey } from './integrations-query'
import { SecretOnce } from './SecretOnce'

const ROUTE = '/api/ops/v1/api-keys'
const scope = stepUpScopeFor(ROUTE, 'post')

const NEVER = 'never'
const LIFETIME_OPTIONS = [
  ...API_KEY_LIFETIMES.map((days) => ({
    value: String(days),
    label: days === 365 ? '1 year' : `${days} days`,
  })),
  { value: NEVER, label: 'Never expires' },
]

const formSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name the system that uses it.')
    .max(API_KEY_NAME_MAX),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1, 'Choose what it may read.'),
  expiresInDays: z
    .union(API_KEY_LIFETIMES.map((days) => z.literal(days)))
    .nullable(),
})

type Made = { prefix: string; secret: string | null }

/**
 * Makes an API key, behind a fresh code. The secret comes back in the
 * answer and is shown here once, with a call that uses it.
 *
 * With `nameChoices` the name is picked from that list: in the demo a
 * typed name would be shown to the next visitor.
 */
export function NewApiKeyForm({
  nameChoices,
}: {
  nameChoices: readonly string[] | null
}) {
  const queryClient = useQueryClient()
  const me = useMe()
  const [keys] = useState(() =>
    createIdempotencyKeys<z.input<typeof formSchema>>()
  )
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<ApiKeyScope[]>(['transfers:read'])
  const [lifetime, setLifetime] = useState('90')
  const [made, setMade] = useState<Made | null>(null)

  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const form = useStepUpForm({
    schema: formSchema,
    scope,
    enforced: me.data?.stepUpEnforced ?? true,
    submit: (request) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { header },
          body: request,
        })
        if (!data) throw new Error('No answer')
        return data
      }),
    onSuccess: async (result) => {
      setMade({ prefix: result.key.prefix, secret: result.secret })
      setName('')
      // As after any action of the console (OpsAction): all that is kept is old
      await queryClient.invalidateQueries({ refetchType: 'none' })
      await queryClient.invalidateQueries({ queryKey: keyListsKey })
    },
  })
  const busy = form.status === 'verifying' || form.status === 'submitting'
  const touched = () => {
    if (form.status !== 'verifying' && form.status !== 'submitting') {
      form.reset()
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setMade(null)
          void form.submit({
            name,
            scopes: API_KEY_SCOPES.filter((each) => scopes.includes(each)),
            expiresInDays: lifetime === NEVER ? null : Number(lifetime),
          })
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Name"
            hint="The system that uses it."
            error={
              form.fieldErrors.name ? (
                <span role="alert">{form.fieldErrors.name}</span>
              ) : undefined
            }
          >
            {nameChoices ? (
              <Select
                value={name}
                onValueChange={(value) => {
                  setName(value)
                  touched()
                }}
                disabled={busy}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose a name" />
                </SelectTrigger>
                <SelectContent>
                  {nameChoices.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {choice}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                value={name}
                maxLength={API_KEY_NAME_MAX}
                placeholder="Accounting system"
                disabled={busy}
                onChange={(event) => {
                  setName(event.target.value)
                  touched()
                }}
              />
            )}
          </Field>
          <Field label="Expires">
            <Select
              value={lifetime}
              onValueChange={(value) => {
                setLifetime(value)
                touched()
              }}
              disabled={busy}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LIFETIME_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field
          error={
            form.fieldErrors.scopes ? (
              <span role="alert">{form.fieldErrors.scopes}</span>
            ) : undefined
          }
        >
          <fieldset
            disabled={busy}
            className="m-0 flex flex-wrap gap-4 border-0 p-0"
          >
            <legend className="mb-1.5 text-body-sm font-medium text-fg">
              What it may read
            </legend>
            {API_KEY_SCOPES.map((each) => (
              <Checkbox
                key={each}
                label={API_KEY_SCOPE_LABELS[each]}
                checked={scopes.includes(each)}
                onCheckedChange={(checked) => {
                  setScopes((current) =>
                    checked === true
                      ? [...current, each]
                      : current.filter((one) => one !== each)
                  )
                  touched()
                }}
              />
            ))}
          </fieldset>
        </Field>
        {form.formError && (
          <p role="alert" className="text-body-sm text-danger-100">
            {form.formError}
          </p>
        )}
        <StepUpButton
          type="submit"
          className="self-start"
          verified={stepUpStore.has(scope)}
          verifying={form.status === 'verifying'}
          loading={form.status === 'submitting'}
        >
          Make the key
        </StepUpButton>
      </form>
      <p aria-live="polite" className="sr-only">
        {made && 'The key was made. Its secret is shown below, once.'}
      </p>
      {made && (
        <SecretOnce
          label={`The key ${made.prefix}`}
          secret={made.secret}
          example={
            made.secret
              ? `curl -H "Authorization: Bearer ${made.secret}" ${siteConfig.url}/api/partner/v1/transfers`
              : undefined
          }
        />
      )}
    </div>
  )
}
