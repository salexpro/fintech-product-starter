'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

import { Button, Field, Input } from '@acme/ui'
import { readBackupCode } from '~domain/recovery/backup-codes'
import { recoveryHoldNote } from '~domain/recovery/recovery'
import { api } from '~lib/api/client'
import { errorMessage, isApiError } from '~lib/api/errors'

import { AuthCard } from './AuthCard'
import type { BackIn } from './back-in'

/** For somebody who has nothing left. Staff check who they are first. */
const SUPPORT_HREF = 'mailto:support@example.org'

/** A field for a backup code, as it is written on paper. */
export function BackupCodeField({
  value,
  onChange,
  error,
  takesFocus = false,
}: {
  value: string
  onChange: (value: string) => void
  error?: string | null
  /** For a field that takes the place of what was pressed. */
  takesFocus?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (takesFocus) input.current?.focus()
  }, [takesFocus])
  return (
    <Field
      label="Backup code"
      hint="One of the ten you saved with your authenticator app. Each works once."
      error={error ? <span role="alert">{error}</span> : undefined}
    >
      <Input
        ref={input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono uppercase"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        placeholder="XXXXX-XXXXX"
      />
    </Field>
  )
}

/**
 * The second step of a sign-in for somebody without their phone. It says
 * what a backup code costs before one is used.
 */
export function BackupCodeForm({
  holdHours,
  onBackIn,
  onStartAgain,
  onBack,
}: {
  /** For how long nothing leaves the account after it. */
  holdHours: number
  onBackIn: (back: BackIn) => void
  /** The password was given too long ago. */
  onStartAgain: (message: string) => void
  onBack: () => void
}) {
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    if (readBackupCode(code) === null) {
      setError('A backup code has ten letters and digits.')
      return
    }
    setPending(true)
    setError(null)
    try {
      const { data } = await api.POST('/api/v1/recovery/backup-code', {
        body: { code },
      })
      if (data) onBackIn(data)
    } catch (failure) {
      const message = errorMessage(failure)
      if (isApiError(failure) && failure.code === 'SIGN_IN_AGAIN') {
        onStartAgain(message)
        return
      }
      setError(message)
    } finally {
      setPending(false)
    }
  }

  return (
    <AuthCard title="Sign in with a backup code">
      <form noValidate className="flex flex-col gap-5" onSubmit={submit}>
        <BackupCodeField
          takesFocus
          value={code}
          error={error}
          onChange={(value) => {
            setCode(value)
            if (error) setError(null)
          }}
        />
        <p className="text-body-sm text-fg-muted">
          {recoveryHoldNote(holdHours)}
        </p>
        <div className="flex flex-col gap-2">
          <Button type="submit" size="lg" fullWidth loading={pending}>
            Sign in
          </Button>
          <Button variant="ghost" fullWidth disabled={pending} onClick={onBack}>
            Use the authenticator app
          </Button>
        </div>
        <p className="text-center text-body-sm text-fg-muted">
          No backup codes either?{' '}
          <a
            href={SUPPORT_HREF}
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            Contact support
          </a>
        </p>
      </form>
    </AuthCard>
  )
}
