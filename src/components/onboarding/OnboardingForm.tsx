'use client'

import { useMutation } from '@tanstack/react-query'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { CircleAlert } from 'lucide-react'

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
  onboardingDraftSchema,
  RESIDENCE_COUNTRIES,
  RESIDENCE_COUNTRY_LABELS,
  SOURCE_OF_FUNDS_LABELS,
  SOURCES_OF_FUNDS,
  type InfoRequest,
  type OnboardingAnswersInput,
  type OnboardingDraftInput,
} from '~domain/onboarding/answers'
import { api } from '~lib/api/client'
import { errorMessage, isApiError } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'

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
    answers?.politicallyExposed == null
      ? ''
      : answers.politicallyExposed
        ? 'yes'
        : 'no',
  expectedActivity: answers?.expectedActivity ?? '',
})

/** What the fields hold, with null for a question not answered yet. */
const answersOf = (values: Values) => ({
  residenceCountry: values.residenceCountry || null,
  employmentStatus: values.employmentStatus || null,
  sourceOfFunds: values.sourceOfFunds || null,
  politicallyExposed:
    values.politicallyExposed === ''
      ? null
      : values.politicallyExposed === 'yes',
  expectedActivity: values.expectedActivity || null,
})

type Built<Request> =
  { ok: true; request: Request } | { ok: false; errors: Record<string, string> }

/** The issues of a parse, one message per field. */
function errorsOf(issues: { path: PropertyKey[]; message: string }[]) {
  const errors: Record<string, string> = {}
  for (const issue of issues) {
    const path = issue.path.map(String).join('.')
    if (!(path in errors)) errors[path] = issue.message
  }
  return errors
}

/**
 * The body of "save for later". A draft may be partial, so a question
 * not answered yet is sent as null and is not an error.
 */
function draftOf(values: Values): Built<OnboardingDraftInput> {
  const parsed = onboardingDraftSchema.safeParse(answersOf(values))
  return parsed.success
    ? { ok: true, request: answersOf(values) as OnboardingDraftInput }
    : { ok: false, errors: errorsOf(parsed.error.issues) }
}

/** The body of a sending, or field errors when a question is not answered. */
function requestOf(
  values: Values,
  requestedInfo: InfoRequest | null
): Built<OnboardingAnswersInput> {
  const parsed = onboardingAnswersSchema.safeParse(answersOf(values))
  const errors = parsed.success ? {} : errorsOf(parsed.error.issues)
  if (requestedInfo === 'expected_activity' && !values.expectedActivity) {
    errors.expectedActivity = INFO_REQUEST_COPY[requestedInfo].missing
  }
  if (!parsed.success || Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, request: parsed.data }
}

/** The questions in the order the form shows them, for focus. */
const FIELD_ORDER: readonly (keyof Values)[] = [
  'expectedActivity',
  'residenceCountry',
  'employmentStatus',
  'sourceOfFunds',
  'politicallyExposed',
]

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
  /**
   * Moves focus to the first question once the form is on the page,
   * for a form the person opened with a button that is then gone.
   */
  focusFirst?: boolean
}

/**
 * The short form of an identity application.
 *
 * Every answer is a choice from a fixed list. This app runs as a public
 * demo, and asks for nothing a visitor would type about themselves:
 * the name is the one they signed in with. A real product asks for
 * much more (see docs/flows/onboarding.md).
 *
 * Two ways out: save and finish later, or send for checking. A save
 * takes the form as it is, answered in part or not at all. A sending
 * needs every answer. Both go out under an idempotency key of their
 * content, so a second press of
 * the same thing is the same request. What the page shows afterwards is
 * the server's answer, handed to `onDone`.
 */
export function OnboardingForm({
  name,
  answers,
  requestedInfo,
  onDone,
  focusFirst = false,
}: OnboardingFormProps) {
  const [values, setValues] = useState<Values>(() => valuesOf(answers))
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [keys] = useState(() => ({
    save: createIdempotencyKeys<OnboardingDraftInput>(),
    send: createIdempotencyKeys<OnboardingAnswersInput>(),
  }))
  const formId = useId()
  const idOf = (key: keyof Values) => `${formId}-${key}`
  const pepLabel = useId()
  const pepHint = useId()
  const pepError = useId()
  // Set when an attempt failed on a question, so the next render moves
  // focus to the first one the person has to fix
  const focusInvalid = useRef(false)

  const save = useMutation({
    ...writePolicy('saveOnboardingDraft'),
    mutationFn: (request: OnboardingDraftInput) =>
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
  // One save or send at a time, even for two presses in one frame
  const { guard, inFlight } = useSubmitGuard()
  const busy = inFlight || save.isPending || send.isPending
  const failed = save.error ?? send.error

  useEffect(() => {
    if (!focusFirst) return
    const first = requestedInfo ? 'expectedActivity' : 'residenceCountry'
    document.getElementById(`${formId}-${first}`)?.focus()
  }, [focusFirst, formId, requestedInfo])

  // Runs once the questions are enabled again, so a field can take focus
  useEffect(() => {
    if (!focusInvalid.current) return
    focusInvalid.current = false
    const first = FIELD_ORDER.find((key) => key in fieldErrors)
    if (!first) return
    const control = document.getElementById(idOf(first))
    // A select's trigger, or the first choice of a group of choices
    const target =
      control?.getAttribute('role') === 'radiogroup'
        ? control.querySelector<HTMLElement>(
            '[role=radio][data-state=checked], [role=radio]'
          )
        : control
    target?.focus()
  })

  /** Shows field errors, and moves focus to the first of them. */
  const refuse = (errors: Record<string, string>) => {
    focusInvalid.current = Object.keys(errors).length > 0
    setFieldErrors(errors)
  }

  const set = <Key extends keyof Values>(key: Key, value: Values[Key]) => {
    setValues((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  /**
   * Shows what is missing, or sends a request that was built. A send
   * does not start while another save or send is in flight.
   */
  const attempt = <Request,>(
    how: 'saved' | 'sent',
    built: Built<Request>,
    mutate: (request: Request) => Promise<OnboardingData>
  ) => {
    if (!built.ok) {
      refuse(built.errors)
      return
    }
    return guard(async () => {
      setFieldErrors({})
      ;(how === 'saved' ? send : save).reset()
      try {
        onDone(await mutate(built.request), how)
      } catch (error) {
        if (isApiError(error)) refuse({ ...error.fieldErrors })
      }
    })
  }

  const run = (how: 'saved' | 'sent') =>
    how === 'saved'
      ? attempt(how, draftOf(values), save.mutateAsync)
      : attempt(how, requestOf(values, requestedInfo), send.mutateAsync)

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
          controlId={idOf('expectedActivity')}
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
        controlId={idOf('residenceCountry')}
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
        controlId={idOf('employmentStatus')}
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
        controlId={idOf('sourceOfFunds')}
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
        {/* Wired as Field wires a select: required, its hint, its error */}
        <p id={pepLabel} className="text-label text-fg">
          Do you hold, or have you held, a senior public office?{' '}
          <span aria-hidden className="text-danger-100">
            *
          </span>
        </p>
        <p id={pepHint} className="text-caption text-fg-subtle">
          Or are you a close family member or associate of someone who has? This
          is what a politically exposed person means.
        </p>
        <RadioCardGroup
          id={idOf('politicallyExposed')}
          aria-labelledby={pepLabel}
          aria-required
          aria-invalid={Boolean(fieldErrors.politicallyExposed) || undefined}
          aria-describedby={
            fieldErrors.politicallyExposed ? `${pepHint} ${pepError}` : pepHint
          }
          className="sm:grid-cols-2 aria-invalid:[&_[role=radio]]:border-danger-100"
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
          <p
            id={pepError}
            className="flex items-start gap-1 text-caption text-danger-100"
          >
            <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            <span role="alert">{fieldErrors.politicallyExposed}</span>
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
