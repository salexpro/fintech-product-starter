'use client'

import Link from 'next/link'
import { useEffect, useRef, useState, type FormEvent } from 'react'

import { Button, Field, Input } from '@acme/ui'
import { PASSWORD_LINK_MINUTES } from '~domain/recovery/recovery'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import { SIGN_IN_PATH } from '~lib/auth/paths'

/**
 * Asks for a link to a new password. What it says afterwards is the same for
 * every address: the page does not know who has an account, and says so.
 */
export function ForgotPasswordForm() {
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const answer = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (sentTo) answer.current?.focus()
  }, [sentTo])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    if (!email.trim()) {
      setError('Enter the email you sign in with.')
      return
    }
    setPending(true)
    setError(null)
    try {
      await api.POST('/api/v1/recovery/password-link', { body: { email } })
      setSentTo(email.trim())
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  if (sentTo) {
    return (
      <div className="flex flex-col gap-5">
        <p ref={answer} tabIndex={-1} className="text-body outline-none">
          If there is an account for{' '}
          <strong className="font-medium break-all">{sentTo}</strong>, a link is
          on its way to it. It works once, for {PASSWORD_LINK_MINUTES} minutes.
        </p>
        <p className="text-body-sm text-fg-muted">
          Nothing there? Look in the spam folder, and check the address. After
          three links it can take up to an hour until we send another.
        </p>
        <div className="flex flex-col gap-2">
          <Button variant="outline" fullWidth onClick={() => setSentTo(null)}>
            Try another address
          </Button>
          <Button asChild variant="ghost" fullWidth>
            <Link href={SIGN_IN_PATH}>Back to sign in</Link>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <form noValidate className="flex flex-col gap-5" onSubmit={submit}>
      <Field
        label="Email"
        error={error ? <span role="alert">{error}</span> : undefined}
      >
        <Input
          type="email"
          name="email"
          autoComplete="username"
          inputMode="email"
          spellCheck={false}
          autoCapitalize="off"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
            if (error) setError(null)
          }}
        />
      </Field>
      <div className="flex flex-col gap-2">
        <Button type="submit" size="lg" fullWidth loading={pending}>
          Send me a link
        </Button>
        <Button asChild variant="ghost" fullWidth>
          <Link href={SIGN_IN_PATH}>Back to sign in</Link>
        </Button>
      </div>
    </form>
  )
}
