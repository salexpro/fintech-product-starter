'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { z } from 'zod'

import type { StepUpScope } from '~domain/step-up/policy'
import { errorMessage, isApiError } from '~lib/api/errors'

import { isStepUpCancelled } from './step-up-ui'
import {
  ensureStepUp,
  withStepUp,
  type StepUpDeps,
  type StepUpSubject,
} from './with-step-up'

export type StepUpFormStatus =
  /** Nothing in flight. */
  | 'idle'
  /** The prompt is open. */
  | 'verifying'
  /** The request is on its way. */
  | 'submitting'
  /** The server confirmed it. */
  | 'success'

export interface StepUpFormOptions<
  Schema extends z.ZodType,
  Result,
> extends StepUpDeps {
  /** What a valid form looks like. */
  schema: Schema
  /** The step-up scope of the route the form posts to. */
  scope: StepUpScope
  /**
   * What the code is for, from the values that passed the check: the
   * request as `submit` will send it, and the words for the prompt. Where
   * the scope covers one request and this is left out, the form sends
   * first and is asked for a code then.
   */
  asksFor?: (values: z.output<Schema>) => StepUpSubject
  /** Sends the request. It runs after validation and verification. */
  submit: (values: z.output<Schema>) => Promise<Result>
  /**
   * Pass false while the server's step-up kill switch is on (`/me` says
   * so). The form then sends without asking first, because the server
   * will not ask either, and the person may have no way to verify.
   */
  enforced?: boolean
  onSuccess?: (result: Result) => void
}

export interface StepUpForm<Result> {
  /** Runs the whole flow for the given values. Resolves to the result, or to undefined when it stopped early. */
  submit(values: unknown): Promise<Result | undefined>
  status: StepUpFormStatus
  /** Problems with single fields, by dotted path, from the form or the server. */
  fieldErrors: Readonly<Record<string, string>>
  /** A problem with the request as a whole. */
  formError: string | null
  /** What was thrown for it, for a form that says more than the words. */
  failure: unknown
  reset(): void
}

/**
 * A form whose submit is behind step-up, in the order that wastes
 * nobody's time:
 *
 * 1. Validate. A form with a mistake in it stops here, with field
 *    errors and no prompt.
 * 2. Verify. If this tab knows of no live grant, the person is asked
 *    now, for the request the form is about to send. Closing the prompt
 *    stops here, and nothing was sent. This step is skipped while the
 *    server's kill switch is on.
 * 3. Submit. If the server still asks for verification (the grant ran
 *    out, or was spent in another tab), the person is asked once more
 *    and the request is sent again.
 *
 * The status only becomes `success` after the server answers. Field
 * errors from the server land in the same place as the form's own.
 */
export function useStepUpForm<Schema extends z.ZodType, Result>(
  options: StepUpFormOptions<Schema, Result>
): StepUpForm<Result> {
  const [status, setStatus] = useState<StepUpFormStatus>('idle')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState<unknown>(null)
  const formError = failure === null ? null : errorMessage(failure)

  // The latest options, without making `submit` change on every render
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })
  // A second submit while one is running does nothing
  const running = useRef(false)

  const submit = useCallback(async (values: unknown) => {
    if (running.current) return undefined
    const {
      schema,
      scope,
      asksFor,
      submit: send,
      onSuccess,
      enforced = true,
      ui,
      store,
    } = latest.current
    const deps = { ui, store }

    const parsed = schema.safeParse(values)
    if (!parsed.success) {
      const errors: Record<string, string> = {}
      for (const issue of parsed.error.issues) {
        const path = issue.path.join('.')
        if (!(path in errors)) errors[path] = issue.message
      }
      setFieldErrors(errors)
      setFailure(null)
      setStatus('idle')
      return undefined
    }

    running.current = true
    setFieldErrors({})
    setFailure(null)
    try {
      const subject = asksFor?.(parsed.data) ?? {}
      if (enforced) {
        setStatus('verifying')
        await ensureStepUp(scope, { ...deps, ...subject })
      }

      setStatus('submitting')
      const result = await withStepUp(() => send(parsed.data), {
        scope,
        approval: subject.approval,
        ...deps,
      })
      setStatus('success')
      onSuccess?.(result)
      return result
    } catch (error) {
      setStatus('idle')
      // Closing the prompt is a choice, not a failure
      if (isStepUpCancelled(error)) return undefined
      if (isApiError(error)) setFieldErrors({ ...error.fieldErrors })
      if (!isApiError(error) || Object.keys(error.fieldErrors).length === 0) {
        setFailure(error)
      }
      return undefined
    } finally {
      running.current = false
    }
  }, [])

  const reset = useCallback(() => {
    setStatus('idle')
    setFieldErrors({})
    setFailure(null)
  }, [])

  return { submit, status, fieldErrors, formError, failure, reset }
}
