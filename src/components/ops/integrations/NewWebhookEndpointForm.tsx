'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'
import { z } from 'zod'

import { Checkbox, Field, Input, StepUpButton } from '@acme/ui'
import { checkWebhookUrl } from '~domain/integrations/webhook-url'
import {
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENT_TYPES,
  type WebhookEventType,
} from '~domain/integrations/webhooks'
import { useMe } from '~components/auth/use-me'
import { api } from '~lib/api/client'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { stepUpStore } from '~lib/auth/step-up-store'
import { useStepUpForm } from '~lib/auth/use-step-up-form'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

import { endpointListsKey } from './integrations-query'
import { SecretOnce } from './SecretOnce'

const ROUTE = '/api/ops/v1/webhooks'
const scope = stepUpScopeFor(ROUTE, 'post')

const formSchema = z.object({
  url: z.string().superRefine((url, context) => {
    const checked = checkWebhookUrl(url)
    if (!checked.ok)
      context.addIssue({ code: 'custom', message: checked.message })
  }),
  eventTypes: z
    .array(z.enum(WEBHOOK_EVENT_TYPES))
    .min(1, 'Choose at least one event.'),
})

/**
 * Adds a webhook endpoint, behind a fresh code. Its signing secret is
 * shown here once. With `fixedUrl`, as in the demo, the URL is not
 * typed: every delivery goes to the sink inside the app.
 */
export function NewWebhookEndpointForm({
  fixedUrl,
}: {
  fixedUrl: string | null
}) {
  const queryClient = useQueryClient()
  const me = useMe()
  const [keys] = useState(() =>
    createIdempotencyKeys<z.input<typeof formSchema>>()
  )
  const [url, setUrl] = useState(fixedUrl ?? '')
  const [types, setTypes] = useState<WebhookEventType[]>([
    ...WEBHOOK_EVENT_TYPES,
  ])
  const [secret, setSecret] = useState<string | null | undefined>(undefined)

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
      setSecret(result.secret)
      if (!fixedUrl) setUrl('')
      // As after any action of the console (OpsAction): all that is kept is old
      await queryClient.invalidateQueries({ refetchType: 'none' })
      await queryClient.invalidateQueries({ queryKey: endpointListsKey })
    },
  })
  const busy = form.status === 'verifying' || form.status === 'submitting'
  const touched = () => {
    if (!busy) form.reset()
  }

  return (
    <div className="flex flex-col gap-4">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setSecret(undefined)
          void form.submit({
            url,
            eventTypes: WEBHOOK_EVENT_TYPES.filter((type) =>
              types.includes(type)
            ),
          })
        }}
      >
        <Field
          label="URL"
          hint={
            fixedUrl
              ? 'In the demo, webhooks go to a sink inside this app, and nowhere else.'
              : 'An https address. Where it leads is checked each time a webhook is sent: only public addresses get one.'
          }
          error={
            form.fieldErrors.url ? (
              <span role="alert">{form.fieldErrors.url}</span>
            ) : undefined
          }
        >
          <Input
            value={url}
            readOnly={Boolean(fixedUrl)}
            placeholder="https://hooks.example.org/payments"
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            disabled={busy}
            onChange={(event) => {
              setUrl(event.target.value)
              touched()
            }}
          />
        </Field>
        <Field
          error={
            form.fieldErrors.eventTypes ? (
              <span role="alert">{form.fieldErrors.eventTypes}</span>
            ) : undefined
          }
        >
          <fieldset
            disabled={busy}
            className="m-0 flex flex-wrap gap-4 border-0 p-0"
          >
            <legend className="mb-1.5 text-body-sm font-medium text-fg">
              Events to send
            </legend>
            {WEBHOOK_EVENT_TYPES.map((type) => (
              <Checkbox
                key={type}
                label={WEBHOOK_EVENT_LABELS[type]}
                checked={types.includes(type)}
                onCheckedChange={(checked) => {
                  setTypes((current) =>
                    checked === true
                      ? [...current, type]
                      : current.filter((one) => one !== type)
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
          Add the endpoint
        </StepUpButton>
      </form>
      <p aria-live="polite" className="sr-only">
        {secret !== undefined &&
          'The endpoint was added. Its signing secret is shown below, once.'}
      </p>
      {secret !== undefined && (
        <SecretOnce label="Signing secret" secret={secret} />
      )}
    </div>
  )
}
