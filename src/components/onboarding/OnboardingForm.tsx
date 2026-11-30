'use client'

import { useMutation } from '@tanstack/react-query'
import { useId, useState, type FormEvent, type ReactNode } from 'react'

import {
  Button,
  Field,
  Input,
  RadioCard,
  RadioCardGroup,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@acme/ui'
import {
  EMPLOYMENT_STATUS_LABELS,
  EMPLOYMENT_STATUSES,
  EXPECTED_ACTIVITY,
  EXPECTED_ACTIVITY_LABELS,
  INFO_REQUEST_COPY,
  onboardingAnswersSchema,
  RESIDENCE_COUNTRIES,
  RESIDENCE_COUNTRY_LABELS,
  SOURCE_OF_FUNDS_LABELS,
  SOURCES_OF_FUNDS,
  type InfoRequest,
  type OnboardingAnswersInput,
} from '~domain/onboarding/answers'
import { api } from '~lib/api/client'
import { errorMessage, isApiError } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'

import type { OnboardingAnswersData, OnboardingData } from './onboarding-query'
import { ANSWERS_ANCHOR } from './OnboardingStatusCard'

/** What the fields hold. An empty string is a question not answered yet. */
interface Values {
  residenceCountry: string
  employmentStatus: string
  sourceOfFunds: string
  politicallyExposed: '' | 'yes' | 'no'
  expectedActivity: string
}

const valuesOf = (answers: OnboardingAnswersData | null): Values => ({
  residenceCountry: answers?.residenceCountry ?? '',
  employmentStatus: answers?.employmentStatus ?? '',
  sourceOfFunds: answers?.sourceOfFunds ?? '',
  politicallyExposed:
    answers === null ? '' : answers.politicallyExposed ? 'yes' : 'no',
  expectedActivity: answers?.expectedActivity ?? '',
})

/** The request body, or field errors when a question is not answered. */
function requestOf(
  values: Values,
  requestedInfo: InfoRequest | null
):
  | { ok: true; request: OnboardingAnswersInput }
  | { ok: false; errors: Record<string, string> } {
  const parsed = onboardingAnswersSchema.safeParse({
    residenceCountry: values.residenceCountry || undefined,
    employmentStatus: values.employmentStatus || undefined,
    sourceOfFunds: values.sourceOfFunds || undefined,
    politicallyExposed:
      values.politicallyExposed === ''
        ? undefined
        : values.politicallyExposed === 'yes',
    expectedActivity: values.expectedActivity || null,
  })
  const errors: Record<string, string> = {}
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.join('.')
      if (!(path in errors)) errors[path] = issue.message
    }
  }
  if (requestedInfo === 'expected_activity' && !values.expectedActivity) {
    errors.expectedActivity = INFO_REQUEST_COPY[requestedInfo].missing
  }
  if (!parsed.success || Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, request: parsed.data }
}

/** The body of a success. The client throws for every failure. */
function answered(data: OnboardingData | undefined): OnboardingData {
  if (!data) throw new Error('The server sent an empty answer')
  return data
}

export interface OnboardingFormProps {
  /** The name on the application: the one the person signed in with. */
  name: string
  /** What the person answered last time, or null. */
  answers: OnboardingAnswersData | null
  /** The one more question a check asked, while it waits for an answer. */
  requestedInfo: InfoRequest | null
  /** Called with the server's answer after a save or a send. */
  onDone: (view: OnboardingData, how: 'saved' | 'sent') => void
}

/**
 * The short form of an identity application.
 *
 * Every answer is a choice from a fixed list. This app runs as a public
 * demo, and asks for nothing a visitor would type about themselves:
 * the name is the one they signed in with. A real product asks for
 * much more (see docs/flows/onboarding.md).
 *
 * Two ways out: save and finish later, or send for checking. Both go
 * out under an idempotency key of their content, so a second press of
 * the same thing is the same request. What the page shows afterwards is
 * the server's answer, handed to `onDone`.
 */
export function OnboardingForm({
  name,
  answers,
  requestedInfo,
  onDone,
}: OnboardingFormProps) {
  const [values, setValues] = useState<Values>(() => valuesOf(answers))
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [keys] = useState(() => ({
    save: createIdempotencyKeys<OnboardingAnswersInput>(),
    send: createIdempotencyKeys<OnboardingAnswersInput>(),
  }))
  const pepLabel = useId()

  const save = useMutation({
    ...writePolicy('saveOnboardingDraft'),
    mutationFn: (request: OnboardingAnswersInput) =>
      sendWithIdempotencyKey(keys.save, request, async (header) => {
        const { data } = await api.PUT('/api/v1/onboarding/draft', {
          params: { header },
          body: request,
        })
        return answered(data)
      }),
  })
  const send = useMutation({
    ...writePolicy('submitOnboarding'),
    mutationFn: (request: OnboardingAnswersInput) =>
      sendWithIdempotencyKey(keys.send, request, async (header) => {
        const { data } = await api.POST('/api/v1/onboarding/submit', {
          params: { header },
          body: request,
        })
        return answered(data)
      }),
  })
  const busy = save.isPending || send.isPending
  const failed = save.error ?? send.error

  const set = <Key extends keyof Values>(key: Key, value: Values[Key]) => {
    setValues((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  const run = async (how: 'saved' | 'sent') => {
    if (busy) return
    const built = requestOf(values, requestedInfo)
    if (!built.ok) {
      setFieldErrors(built.errors)
      return
    }
    setFieldErrors({})
    const mutation = how === 'saved' ? save : send
    ;(how === 'saved' ? send : save).reset()
    try {
      onDone(await mutation.mutateAsync(built.request), how)
    } catch (error) {
      if (isApiError(error)) setFieldErrors({ ...error.fieldErrors })
    }
  }

  const errorOf = (key: keyof Values): ReactNode =>
    fieldErrors[key] ? <span role="alert">{fieldErrors[key]}</span> : undefined

  return (
    <form
      id={ANSWERS_ANCHOR}
      noValidate
      aria-label="Your answers"
      className="flex scroll-mt-24 flex-col gap-5"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        void run('sent')
      }}
    >
      <Field
        label="Name"
        hint="From your sign-in. This demo asks only for choices from lists, and stores nothing you type about yourself."
      >
        <Input value={name} readOnly />
      </Field>

      {requestedInfo && (
        <Field
          label={INFO_REQUEST_COPY[requestedInfo].question}
          hint={INFO_REQUEST_COPY[requestedInfo].hint}
          error={errorOf('expectedActivity')}
          required
        >
          <Select
            value={values.expectedActivity}
            onValueChange={(value) => set('expectedActivity', value)}
            disabled={busy}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose an amount" />
            </SelectTrigger>
            <SelectContent>
              {EXPECTED_ACTIVITY.map((value) => (
                <SelectItem key={value} value={value}>
                  {EXPECTED_ACTIVITY_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}

      <Field
        label="Country you live in"
        error={errorOf('residenceCountry')}
        required
      >
        <Select
          value={values.residenceCountry}
          onValueChange={(value) => set('residenceCountry', value)}
          disabled={busy}
        >
          <SelectTrigger>
            <SelectValue placeholder="Choose a country" />
          </SelectTrigger>
          <SelectContent>
            {RESIDENCE_COUNTRIES.map((value) => (
              <SelectItem key={value} value={value}>
                {RESIDENCE_COUNTRY_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field
        label="Employment status"
        error={errorOf('employmentStatus')}
        required
      >
        <Select
          value={values.employmentStatus}
          onValueChange={(value) => set('employmentStatus', value)}
          disabled={busy}
        >
          <SelectTrigger>
            <SelectValue placeholder="Choose a status" />
          </SelectTrigger>
          <SelectContent>
            {EMPLOYMENT_STATUSES.map((value) => (
              <SelectItem key={value} value={value}>
                {EMPLOYMENT_STATUS_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field
        label="Where your money comes from"
        error={errorOf('sourceOfFunds')}
        required
      >
        <Select
          value={values.sourceOfFunds}
          onValueChange={(value) => set('sourceOfFunds', value)}
          disabled={busy}
        >
          <SelectTrigger>
            <SelectValue placeholder="Choose the main source" />
          </SelectTrigger>
          <SelectContent>
            {SOURCES_OF_FUNDS.map((value) => (
              <SelectItem key={value} value={value}>
                {SOURCE_OF_FUNDS_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <div className="flex flex-col gap-2">
        <p id={pepLabel} className="text-label text-fg">
          Do you hold, or have you held, a senior public office?
        </p>
        <p className="text-caption text-fg-subtle">
          Or are you a close family member or associate of someone who has? This
          is what a politically exposed person means.
        </p>
        <RadioCardGroup
          aria-labelledby={pepLabel}
          aria-invalid={Boolean(fieldErrors.politicallyExposed) || undefined}
          className="sm:grid-cols-2"
          value={values.politicallyExposed}
          onValueChange={(value) =>
            set('politicallyExposed', value as Values['politicallyExposed'])
          }
          disabled={busy}
        >
          <RadioCard value="no" title="No" />
          <RadioCard value="yes" title="Yes" />
        </RadioCardGroup>
        {fieldErrors.politicallyExposed && (
          <p role="alert" className="text-caption text-danger-100">
            {fieldErrors.politicallyExposed}
          </p>
        )}
      </div>

      {failed && Object.keys(fieldErrors).length === 0 && (
        <p role="alert" className="text-body-sm text-danger-100">
          {errorMessage(failed)}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          variant="outline"
          loading={save.isPending}
          disabled={send.isPending}
          onClick={() => void run('saved')}
        >
          Save for later
        </Button>
        <Button
          type="submit"
          loading={send.isPending}
          disabled={save.isPending}
        >
          Send for checking
        </Button>
      </div>
    </form>
  )
}
