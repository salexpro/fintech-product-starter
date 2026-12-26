'use client'

import { KeyRound } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'

import {
  Button,
  Divider,
  Field,
  Input,
  OTPInput,
  PasswordInput,
} from '@acme/ui'
import { authClient } from '~lib/auth/auth-client'
import { usePasskeySupport } from '~lib/auth/passkeys'
import { FORGOT_PASSWORD_PATH } from '~lib/auth/paths'
import { siteConfig } from '~lib/site'

import { AuthCard } from './AuthCard'
import { BackupCodeForm } from './BackupCodeForm'
import { NewAppStep } from './NewAppStep'

type Step = 'password' | 'code' | 'backup_code' | 'new_app'

const TITLE = `Sign in to ${siteConfig.brand}`

/**
 * Sign-in in two steps: email and password, then the authenticator code
 * for people who have set one up. A backup code stands in for that one, and
 * leads on to setting up another app. Or in one: a passkey, in a browser
 * that has them, offered to everyone since the page does not know who
 * is there. Nothing is shown as signed in before
 * the server says so, and an error never says which half was wrong.
 */
export function SignInForm({
  next,
  recoveryHoldHours,
  footer,
}: {
  next: string
  /** For how long nothing leaves an account after a backup code. */
  recoveryHoldHours: number
  /** Under the first step. */
  footer?: ReactNode
}) {
  const router = useRouter()
  const [step, setStep] = useState<Step>('password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [withPasskey, setWithPasskey] = useState(false)
  const passkeys = usePasskeySupport()
  const [error, setError] = useState<string | null>(null)
  const codeInput = useRef<HTMLInputElement>(null)

  const enter = () => {
    // The layouts read the new session cookie on the server
    router.replace(next)
    router.refresh()
  }

  const submitPasskey = async () => {
    if (pending) return
    setPending(true)
    setWithPasskey(true)
    setError(null)
    const result = await authClient.signInWithPasskey()
    if (result.ok) return enter()
    setPending(false)
    setWithPasskey(false)
    setError(result.message)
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

  if (step === 'new_app') return <NewAppStep onDone={enter} />

  if (step === 'backup_code') {
    return (
      <BackupCodeForm
        holdHours={recoveryHoldHours}
        onBackIn={() => setStep('new_app')}
        onStartAgain={(message) => {
          setError(message)
          setStep('password')
        }}
        onBack={() => setStep('code')}
      />
    )
  }

  if (step === 'code') {
    return (
      <AuthCard title={TITLE}>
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
            hint={`The 6-digit code your authenticator app shows for ${siteConfig.brand}.`}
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
                setStep('backup_code')
                setCode('')
                setError(null)
              }}
            >
              Use a backup code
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
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title={TITLE}
      description="Use your email and password. If you have an authenticator app set up, we ask for its code next."
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={submitPassword}
      >
        {error && (
          <p
            role="alert"
            className="rounded-control bg-danger-10 px-3 py-2 text-body-sm text-danger-100"
          >
            {error}
          </p>
        )}
        {passkeys && (
          <>
            <Button
              variant="outline"
              size="lg"
              fullWidth
              loading={withPasskey}
              disabled={pending && !withPasskey}
              onClick={() => void submitPasskey()}
            >
              <KeyRound aria-hidden />
              Sign in with a passkey
            </Button>
            <Divider label="or" />
          </>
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
          loading={pending && !withPasskey}
          disabled={!email || !password || withPasskey}
        >
          Sign in
        </Button>
        <Button asChild variant="ghost" fullWidth className="-mt-3">
          <Link href={FORGOT_PASSWORD_PATH}>Forgot your password?</Link>
        </Button>
      </form>
      {footer}
    </AuthCard>
  )
}
