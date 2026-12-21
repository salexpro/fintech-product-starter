'use client'

import {
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@acme/ui'
import type { Counterparty } from '~domain/travel-rule/details'

import { ANOTHER_PROVIDER, type DetailsFormValues } from './transfer-form'

interface Choice {
  value: string
  label: string
}

const HOLDERS: readonly Choice[] = [
  { value: 'self_hosted', label: 'A private wallet (own keys)' },
  { value: 'provider', label: 'At an exchange or provider' },
]

const RECIPIENTS: readonly Choice[] = [
  { value: 'self', label: 'You' },
  { value: 'other', label: 'Another person' },
]

const errorOf = (message: string | undefined) =>
  message ? <span role="alert">{message}</span> : undefined

/** One question answered from a list. */
function Choose({
  label,
  hint,
  error,
  value,
  onChange,
  placeholder,
  choices,
  disabled,
}: {
  label: string
  hint?: string
  error?: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  choices: readonly Choice[]
  disabled: boolean
}) {
  return (
    <Field label={label} hint={hint} error={errorOf(error)}>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

/**
 * What the Travel Rule needs to know about a new address: who holds the
 * wallet, at which provider, who receives there, and the name of that
 * person when it is not the customer. Asked once, with the address.
 *
 * With `recipientChoices` the name is picked from that list instead of
 * typed, as in the demo, whose people are shared by every visitor.
 */
export function DestinationDetailsFields({
  values,
  onChange,
  errors,
  providers,
  recipientChoices,
  disabled,
}: {
  values: DetailsFormValues
  onChange: (values: DetailsFormValues) => void
  /** By dotted path, as the form and the server name them. */
  errors: Readonly<Record<string, string>>
  /** Null when the list did not load. Undefined while it loads. */
  providers: readonly Counterparty[] | null | undefined
  recipientChoices: readonly string[] | null
  disabled: boolean
}) {
  const set = (patch: Partial<DetailsFormValues>) =>
    onChange({ ...values, ...patch })

  return (
    <>
      <p className="text-body-sm text-fg-muted">
        Transfer rules ask us to know who receives the money before it goes.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choose
          label="What kind of wallet is it?"
          error={errors['details.heldBy']}
          value={values.heldBy}
          onChange={(heldBy) => set({ heldBy, providerId: '' })}
          placeholder="Choose one"
          choices={HOLDERS}
          disabled={disabled}
        />
        <Choose
          label="Who receives the money?"
          error={errors['details.recipient']}
          value={values.recipient}
          onChange={(recipient) => set({ recipient, recipientName: '' })}
          placeholder="Choose one"
          choices={RECIPIENTS}
          disabled={disabled}
        />
      </div>
      {values.heldBy === 'provider' && (
        <Choose
          label="Provider"
          hint={
            providers === null
              ? 'The list did not load. Try again in a moment, or say it is another provider.'
              : 'A transfer to a provider that is not listed takes longer.'
          }
          error={errors['details.providerId']}
          value={values.providerId}
          onChange={(providerId) => set({ providerId })}
          placeholder="Choose the provider"
          choices={[
            ...(providers ?? []).map(({ id, name }) => ({
              value: id,
              label: name,
            })),
            { value: ANOTHER_PROVIDER, label: 'Another provider' },
          ]}
          disabled={disabled}
        />
      )}
      {values.recipient === 'other' &&
        (recipientChoices ? (
          <Choose
            label="Their full name"
            error={errors['details.recipientName']}
            value={values.recipientName}
            onChange={(recipientName) => set({ recipientName })}
            placeholder="Choose a person"
            choices={recipientChoices.map((name) => ({
              value: name,
              label: name,
            }))}
            disabled={disabled}
          />
        ) : (
          <Field
            label="Their full name"
            hint="The name of the person, as their provider or their documents have it."
            error={errorOf(errors['details.recipientName'])}
          >
            <Input
              value={values.recipientName}
              onChange={(event) => set({ recipientName: event.target.value })}
              autoComplete="off"
              maxLength={100}
              disabled={disabled}
            />
          </Field>
        ))}
    </>
  )
}
