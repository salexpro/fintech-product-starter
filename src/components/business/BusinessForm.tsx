'use client'

import { useMutation } from '@tanstack/react-query'
import { CircleAlert, Plus, Trash2 } from 'lucide-react'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'

import {
  Button,
  Checkbox,
  Field,
  firstInvalidField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Typography,
  useFocusAfter,
} from '@acme/ui'
import { ErrorWords } from '~components/auth/ErrorWords'
import type { KybChangeRequest } from '~domain/business/application'
import {
  AUTHORITIES,
  AUTHORITY_LABELS,
  CONTROL_TYPE_LABELS,
  CONTROL_TYPES,
  formatShare,
  FULL_SHARE_BPS,
  MAX_PARTIES,
  NO_OWNER_REASON_LABELS,
  NO_OWNER_REASONS,
  SHARE_CHOICES_BPS,
  type BusinessDetailsInput,
  type BusinessDraftInput,
} from '~domain/business/details'
import {
  SANDBOX_COMPANY_IDS,
  SANDBOX_PERSON_IDS,
  sandboxCompany,
  sandboxPerson,
  type SandboxCompanyId,
  type SandboxPersonId,
} from '~domain/business/sandbox'
import {
  RESIDENCE_COUNTRIES,
  RESIDENCE_COUNTRY_LABELS,
} from '~domain/onboarding/answers'
import { api } from '~lib/api/client'
import { isApiError } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'

import {
  draftOf,
  FORM_STEPS,
  newPerson,
  NO_CONTROL,
  ownershipSoFar,
  requestOf,
  stepErrors,
  stepOfErrors,
  valuesOf,
  wholePartsOf,
  type BusinessValues,
  type FormStep,
  type HoldingValues,
  type PersonValues,
} from './business-form'
import type { BusinessApplicationData } from './business-query'
import { CompanyFacts } from './BusinessRecord'
import { BUSINESS_FORM_ANCHOR } from './BusinessStatusCard'

const STEP_TITLES: Record<FormStep, string> = {
  company: 'The company',
  applicant: 'You',
  people: 'The other people',
}

/** Where a change a reviewer asked for is made. */
const STEP_OF_CHANGE: Record<KybChangeRequest, FormStep> = {
  CHECK_COMPANY: 'company',
  CHECK_AUTHORITY: 'applicant',
  CHECK_PEOPLE: 'people',
}

/** A question with a fixed list of answers. */
function Choice({
  label,
  hint,
  error,
  value,
  onChange,
  options,
  placeholder,
  disabled,
}: {
  label: string
  hint?: ReactNode
  error?: string
  value: string
  onChange: (value: string) => void
  options: readonly { value: string; label: string }[]
  placeholder: string
  disabled: boolean
}) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error ? <span role="alert">{error}</span> : undefined}
      required
    >
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

const optionsOf = <Key extends string>(
  keys: readonly Key[],
  labels: Record<Key, string>
) => keys.map((value) => ({ value, label: labels[value] }))

const COMPANIES = SANDBOX_COMPANY_IDS.map((value) => ({
  value,
  label: sandboxCompany(value).legalName,
}))
const COUNTRIES = optionsOf(RESIDENCE_COUNTRIES, RESIDENCE_COUNTRY_LABELS)
const SHARES = SHARE_CHOICES_BPS.map((bps) => ({
  value: String(bps),
  label: bps === 0 ? 'None' : formatShare(bps),
}))
const CONTROLS = [
  { value: NO_CONTROL, label: 'No other control' },
  ...optionsOf(CONTROL_TYPES, CONTROL_TYPE_LABELS),
]
const YES_NO = [
  { value: 'no', label: 'No' },
  { value: 'yes', label: 'Yes' },
]

/** What is asked about everyone: the share, control and exposure. */
function HoldingFields({
  values,
  onChange,
  errors,
  path,
  self,
  disabled,
  roles,
}: {
  values: HoldingValues
  onChange: (patch: Partial<HoldingValues>) => void
  errors: Record<string, string>
  path: string
  /** Whether the questions are about the applicant. */
  self: boolean
  disabled: boolean
  /** More roles to tick, before "senior manager". */
  roles?: ReactNode
}) {
  const own = self ? 'your' : 'their'
  return (
    <>
      <div className="grid gap-6 sm:grid-cols-2">
        <Choice
          label={self ? 'Your share' : 'Their share'}
          error={errors[`${path}.shareBps`]}
          value={values.shareBps}
          onChange={(shareBps) => onChange({ shareBps })}
          options={SHARES}
          placeholder="Choose a share"
          disabled={disabled}
        />
        <Choice
          label={self ? 'Your control' : 'Their control'}
          hint={`Other than by the size of ${own} share.`}
          error={errors[`${path}.control`]}
          value={values.control}
          onChange={(control) => onChange({ control })}
          options={CONTROLS}
          placeholder="Choose one"
          disabled={disabled}
        />
      </div>
      <Choice
        label={
          self
            ? 'Do you hold, or have you held, a senior public office?'
            : 'Do they hold, or have they held, a senior public office?'
        }
        hint={`A close relative or associate of ${self ? 'yours' : 'theirs'} counts too.`}
        error={errors[`${path}.politicallyExposed`]}
        value={values.politicallyExposed}
        onChange={(value) =>
          onChange({
            politicallyExposed: value as HoldingValues['politicallyExposed'],
          })
        }
        options={YES_NO}
        placeholder="Choose an answer"
        disabled={disabled}
      />
      <div className="flex flex-col gap-3">
        {roles}
        <Checkbox
          label={self ? 'I am a senior manager' : 'Senior manager'}
          checked={values.isSeniorManager}
          onCheckedChange={(on) => onChange({ isSeniorManager: on === true })}
          disabled={disabled}
        />
        {Number(values.shareBps) > 0 && (
          <Checkbox
            label={`${self ? 'I hold my' : 'They hold their'} share through another company`}
            checked={values.throughCompany}
            onCheckedChange={(on) => onChange({ throughCompany: on === true })}
            disabled={disabled}
          />
        )}
      </div>
    </>
  )
}

export interface BusinessFormProps {
  /** The name on the application: the one the applicant signed in with. */
  name: string
  /** What the applicant left last time, or null. */
  application: BusinessApplicationData | null
  /** The share at which a person counts as an owner. */
  thresholdBps: number
  /**
   * Called once the server took a save or a sending. `kept` is the save
   * behind Next, which the applicant did not ask for.
   */
  onDone: (how: 'kept' | 'saved' | 'sent') => Promise<void>
}

/**
 * The business application, in three steps: the company, the applicant
 * and everyone else behind it. The company and the people are picked
 * from a made-up register, so nothing about a real one is typed.
 *
 * A step is checked when the applicant goes on, and all of them on the
 * sending. Going on also saves what is whole, behind the next step, so a
 * reload or the browser's Back loses no finished step. Save for later
 * keeps the parts answered so far. The answer of the server is what the
 * page shows next: `onDone` reads it.
 */
export function BusinessForm({
  name,
  application,
  thresholdBps,
  onDone,
}: BusinessFormProps) {
  const [values, setValues] = useState<BusinessValues>(() =>
    valuesOf(application)
  )
  const [step, setStep] = useState<FormStep>(() =>
    application?.requestedChange
      ? STEP_OF_CHANGE[application.requestedChange]
      : 'company'
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [keys] = useState(() => ({
    save: createIdempotencyKeys<BusinessDraftInput>(),
    send: createIdempotencyKeys<BusinessDetailsInput>(),
  }))
  // The saves behind Next go one after the other, so the last one stands
  const keeping = useRef(Promise.resolve())
  /** What the server holds, or null to read it off the application. */
  const kept = useRef<string | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useFocusAfter()

  const putDraft = (body: BusinessDraftInput) =>
    sendWithIdempotencyKey(keys.save, body, (header) =>
      api.PUT('/api/v1/business/draft', { params: { header }, body })
    )
  const save = useMutation({
    ...writePolicy('saveBusinessDraft'),
    mutationFn: async (body: BusinessDraftInput) => {
      await keeping.current
      return putDraft(body)
    },
  })
  const send = useMutation({
    ...writePolicy('submitBusiness'),
    mutationFn: async (body: BusinessDetailsInput) => {
      await keeping.current
      return sendWithIdempotencyKey(keys.send, body, (header) =>
        api.POST('/api/v1/business/submit', { params: { header }, body })
      )
    },
  })
  const { guard, inFlight } = useSubmitGuard()
  const busy = inFlight || save.isPending || send.isPending
  const failed = save.error ?? send.error

  const at = FORM_STEPS.indexOf(step)
  const { total, hasOwner } = ownershipSoFar(values, thresholdBps)

  const goTo = (next: FormStep) => {
    setStep(next)
    setErrors({})
    focusAfter(heading)
  }
  /** Shows what is wrong, on the step it is in, and moves focus to it. */
  const refuse = (found: Record<string, string>) => {
    if (Object.keys(found).length === 0) return
    setErrors(found)
    setStep(stepOfErrors(found))
    focusAfter(() => firstInvalidField(form.current) ?? heading.current)
  }
  const change = (patch: Partial<BusinessValues>, ...paths: string[]) => {
    setValues((current) => ({ ...current, ...patch }))
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([path]) =>
            !paths.includes(path) &&
            // Any answer can settle a rule across people
            path !== 'people' &&
            path !== 'noOwnerReason'
        )
      )
    )
  }
  const changeApplicant = (patch: Partial<BusinessValues['applicant']>) =>
    change(
      { applicant: { ...values.applicant, ...patch } },
      ...Object.keys(patch).map((field) => `applicant.${field}`)
    )
  const changePerson = (index: number, patch: Partial<PersonValues>) =>
    change(
      {
        people: values.people.map((person, other) =>
          other === index ? { ...person, ...patch } : person
        ),
      },
      ...Object.keys(patch).map((field) => `people.${index}.${field}`),
      // A role stands in for a share
      `people.${index}.shareBps`
    )

  const attempt = (how: 'saved' | 'sent') => {
    const built =
      how === 'saved' ? draftOf(values) : requestOf(values, thresholdBps)
    if (!built.ok) return refuse(built.errors)
    return guard(async () => {
      setErrors({})
      save.reset()
      send.reset()
      try {
        if (how === 'saved') {
          await save.mutateAsync(built.request)
          kept.current = JSON.stringify(wholePartsOf(values))
        } else await send.mutateAsync(built.request as BusinessDetailsInput)
        await onDone(how)
      } catch (error) {
        if (isApiError(error)) refuse({ ...error.fieldErrors })
      }
    })
  }

  /** Saves what is whole, if it changed. The next step does not wait. */
  const keep = () => {
    const request = wholePartsOf(values)
    const body = JSON.stringify(request)
    const before =
      kept.current ?? JSON.stringify(wholePartsOf(valuesOf(application)))
    if (body === before) return
    kept.current = body
    keeping.current = keeping.current.then(async () => {
      try {
        await putDraft(request)
        void onDone('kept')
      } catch {
        // The next save or the sending carries it all, and says what is wrong
        kept.current = null
      }
    })
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (step === 'people') return void attempt('sent')
    const found = stepErrors(step, values)
    if (Object.keys(found).length > 0) return refuse(found)
    keep()
    goTo(FORM_STEPS[at + 1])
  }

  const company = values.company
    ? sandboxCompany(values.company as SandboxCompanyId)
    : null

  return (
    <form
      ref={form}
      id={BUSINESS_FORM_ANCHOR}
      noValidate
      aria-label="Business application"
      className="flex scroll-mt-24 flex-col gap-6"
      onSubmit={onSubmit}
    >
      <div className="flex flex-col gap-1">
        <p className="text-caption text-fg-muted">
          Step {at + 1} of {FORM_STEPS.length}
        </p>
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-h4 text-fg outline-none"
        >
          {STEP_TITLES[step]}
        </h2>
      </div>

      {step === 'company' && (
        <>
          <Choice
            label="Company"
            hint={
              company
                ? `In this sandbox: ${company.note}`
                : 'From a made-up register. This demo stores nothing you type about a real company.'
            }
            error={errors.company}
            value={values.company}
            onChange={(picked) => change({ company: picked }, 'company')}
            options={COMPANIES}
            placeholder="Choose a company"
            disabled={busy}
          />
          {company && <CompanyFacts company={company} />}
        </>
      )}

      {step === 'applicant' && (
        <>
          <Field label="Name" hint="From your sign-in.">
            <Input value={name} readOnly />
          </Field>
          <Choice
            label="Country you live in"
            error={errors['applicant.country']}
            value={values.applicant.country}
            onChange={(country) => changeApplicant({ country })}
            options={COUNTRIES}
            placeholder="Choose a country"
            disabled={busy}
          />
          <Choice
            label="Why you may act for the business"
            error={errors['applicant.authority']}
            value={values.applicant.authority}
            onChange={(authority) => changeApplicant({ authority })}
            options={optionsOf(AUTHORITIES, AUTHORITY_LABELS)}
            placeholder="Choose one"
            disabled={busy}
          />
          <HoldingFields
            self
            values={values.applicant}
            onChange={changeApplicant}
            errors={errors}
            path="applicant"
            disabled={busy}
          />
        </>
      )}

      {step === 'people' && (
        <>
          <Typography variant="body-sm" tone="muted">
            List everyone who holds {formatShare(thresholdBps)} or more or
            controls the business another way, its directors and its senior
            managers. You are on the list already.
          </Typography>
          {values.people.map((person, index) => (
            <fieldset
              key={person.key}
              className="flex min-w-0 flex-col gap-6 border-t border-border pt-4"
            >
              <legend className="pr-2 text-label text-fg">
                Person {index + 1}
              </legend>
              <Choice
                label="Name"
                hint={
                  person.person
                    ? `In this sandbox: ${sandboxPerson(person.person as SandboxPersonId).note}`
                    : 'From the made-up register.'
                }
                error={errors[`people.${index}.person`]}
                value={person.person}
                onChange={(picked) => changePerson(index, { person: picked })}
                options={SANDBOX_PERSON_IDS.filter(
                  (id) =>
                    id === person.person ||
                    !values.people.some((other) => other.person === id)
                ).map((id) => ({ value: id, label: sandboxPerson(id).name }))}
                placeholder="Choose a person"
                disabled={busy}
              />
              <HoldingFields
                self={false}
                values={person}
                onChange={(patch) => changePerson(index, patch)}
                errors={errors}
                path={`people.${index}`}
                disabled={busy}
                roles={
                  <Checkbox
                    label="Director"
                    checked={person.isDirector}
                    onCheckedChange={(on) =>
                      changePerson(index, { isDirector: on === true })
                    }
                    disabled={busy}
                  />
                }
              />
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={busy}
                onClick={() => {
                  change({
                    people: values.people.filter((_, other) => other !== index),
                  })
                  // The errors are by place in the list, which has moved
                  setErrors({})
                  focusAfter(heading)
                }}
              >
                <Trash2 aria-hidden />
                Take off the list
                <span className="sr-only"> person {index + 1}</span>
              </Button>
            </fieldset>
          ))}
          {values.people.length <
            Math.min(MAX_PARTIES - 1, SANDBOX_PERSON_IDS.length) && (
            <Button
              variant="outline"
              className="self-start"
              disabled={busy}
              onClick={() =>
                change({ people: [...values.people, newPerson()] })
              }
            >
              <Plus aria-hidden />
              Add a person
            </Button>
          )}
          <p className="text-body-sm text-fg" aria-live="polite">
            Shares listed, with yours: {formatShare(total)}.
            {total < FULL_SHARE_BPS &&
              ` ${formatShare(FULL_SHARE_BPS - total)} is not listed.`}
          </p>
          {!hasOwner && (
            <Choice
              label="Why no owner is named"
              hint={`Nobody listed holds ${formatShare(thresholdBps)} or more or has control. Add who does, or say why there is nobody and list a senior manager.`}
              error={errors.noOwnerReason}
              value={values.noOwnerReason}
              onChange={(noOwnerReason) => change({ noOwnerReason })}
              options={optionsOf(NO_OWNER_REASONS, NO_OWNER_REASON_LABELS)}
              placeholder="Choose a reason"
              disabled={busy}
            />
          )}
          {errors.people && (
            <p
              role="alert"
              className="flex items-start gap-1 text-body-sm text-danger-100"
            >
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {errors.people}
            </p>
          )}
        </>
      )}

      {failed && Object.keys(errors).length === 0 && (
        <p role="alert" className="text-body-sm text-danger-100">
          <ErrorWords error={failed} />
        </p>
      )}

      {step === 'company' && application === null && (
        <p className="text-body-sm text-fg-muted">
          Next saves this as a business account. That cannot change later.
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {at > 0 && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => goTo(FORM_STEPS[at - 1])}
            className="sm:mr-auto"
          >
            Back
          </Button>
        )}
        <Button
          variant="outline"
          loading={save.isPending}
          disabled={send.isPending}
          onClick={() => void attempt('saved')}
        >
          Save for later
        </Button>
        <Button
          type="submit"
          loading={send.isPending}
          disabled={save.isPending}
        >
          {step === 'people' ? 'Send for checking' : 'Next'}
        </Button>
      </div>
    </form>
  )
}
