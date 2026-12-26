'use client'

import { useEffect, useRef, useState } from 'react'

import { Button, Field, OTPInput } from '@acme/ui'
import { errorMessage } from '~lib/api/errors'
import { createIdempotencyKeys } from '~lib/api/idempotency'

import {
  renewBackupCodes,
  typedCode,
  type RenewRequest,
} from './renew-backup-codes'

/**
 * For an app that is on, and whose backup codes nobody has seen: the answer
 * that held them got lost on the way. It says that the app is on, since
 * whoever takes it off the phone now has nothing left to sign in with, and
 * makes new codes for a code of the app.
 */
export function LostCodes({
  onMade,
  onSkip,
}: {
  onMade: (codes: readonly string[]) => void
  onSkip: () => void
}) {
  const [keys] = useState(() => createIdempotencyKeys<RenewRequest>())
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const codeInput = useRef<HTMLInputElement>(null)
  // It takes the place of the form that the person has just sent
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  const make = async (value: string) => {
    if (pending || value.length !== 6) return
    setPending(true)
    setError(null)
    try {
      const made = await renewBackupCodes(keys, typedCode(value))
      if (made?.backupCodes) return onMade(made.backupCodes)
      setError('The new codes got lost on the way. Make them once more.')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
    setCode('')
    requestAnimationFrame(() => codeInput.current?.focus())
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void make(code)
      }}
    >
      <div className="flex flex-col gap-1">
        <h3 ref={heading} tabIndex={-1} className="text-label outline-none">
          Your app is on already
        </h3>
        <p className="text-body-sm text-fg-muted">
          Keep it on your phone. Its backup codes got lost on the way to you, so
          make new ones. Enter the code the app shows now.
        </p>
      </div>
      <Field
        label="Authenticator code"
        error={error ? <span role="alert">{error}</span> : undefined}
      >
        <OTPInput
          ref={codeInput}
          value={code}
          onValueChange={(value) => {
            setCode(value)
            if (error) setError(null)
          }}
          onComplete={(value) => void make(value)}
          readOnly={pending}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={pending} disabled={code.length !== 6}>
          Make new backup codes
        </Button>
        <Button variant="ghost" disabled={pending} onClick={onSkip}>
          Not now
        </Button>
      </div>
    </form>
  )
}
