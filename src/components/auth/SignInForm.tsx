'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type FormEvent } from 'react'

import { Button, Field, Input, OTPInput, PasswordInput } from '@acme/ui'
import { authClient } from '~lib/auth/auth-client'

type Step = 'password' | 'code'

/**
 * Sign-in in two steps: email and password, then the authenticator code
 * for people who have set one up. Nothing is shown as signed in before
 * the server says so, and an error never says which half was wrong.
 */
export function SignInForm({ next }: { next: string }) {
  const router = useRouter()
  const [step, setStep] = useState<Step>('password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const codeInput = useRef<HTMLInputElement>(null)

  const enter = () => {
    // The layouts read the new session cookie on the server
    router.replace(next)
    router.refresh()
  }

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError(null)
    const result = await authClient.signIn({ email, password })
    if (result.status === 'signed_in') return enter()
    setPending(false)
    if (result.status === 'second_factor') {
      setPassword('')
      setStep('code')
      requestAnimationFrame(() => codeInput.current?.focus())
      return
    }
    setError(result.message)
  }

  const submitCode = async (value: string) => {
    if (pending || value.length !== 6) return
    setPending(true)
    setError(null)
    const result = await authClient.verifySignInCode(value)
    if (result.ok) return enter()
    setPending(false)
    setCode('')
    setError(result.message)
    requestAnimationFrame(() => codeInput.current?.focus())
  }

  if (step === 'code') {
    return (
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          void submitCode(code)
        }}
      >
        <Field
          label="Authenticator code"
          hint="The 6-digit code your authenticator app shows for Acme."
          error={error ? <span role="alert">{error}</span> : undefined}
        >
          <OTPInput
            ref={codeInput}
            value={code}
            onValueChange={(value) => {
              setCode(value)
              if (error) setError(null)
            }}
            onComplete={(value) => void submitCode(value)}
            readOnly={pending}
          />
        </Field>
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            size="lg"
            fullWidth
            loading={pending}
            disabled={code.length !== 6}
          >
            Verify and sign in
          </Button>
          <Button
            variant="ghost"
            fullWidth
            disabled={pending}
            onClick={() => {
              setStep('password')
              setCode('')
              setError(null)
            }}
          >
            Use another account
          </Button>
        </div>
      </form>
    )
  }

  return (
    <form noValidate className="flex flex-col gap-5" onSubmit={submitPassword}>
      {error && (
        <p
          role="alert"
          className="rounded-control bg-danger-10 px-3 py-2 text-body-sm text-danger-100"
        >
          {error}
        </p>
      )}
      <Field label="Email">
        <Input
          type="email"
          name="email"
          autoComplete="username"
          inputMode="email"
          spellCheck={false}
          autoCapitalize="off"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </Field>
      <Field label="Password">
        <PasswordInput
          name="password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      <Button
        type="submit"
        size="lg"
        fullWidth
        loading={pending}
        disabled={!email || !password}
      >
        Sign in
      </Button>
    </form>
  )
}
