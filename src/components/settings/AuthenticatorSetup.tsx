'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { Check, Copy } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'

import { Button, Field, OTPInput, PasswordInput } from '@acme/ui'
import { QrCode } from '~components/app/QrCode'
import { authClient, type AuthenticatorSetup } from '~lib/auth/auth-client'
import { stepUpStore } from '~lib/auth/step-up-store'

type Step =
  | { name: 'idle' }
  | { name: 'password' }
  | ({ name: 'scan' } & AuthenticatorSetup)

/** A key in groups of four is easier to type into an app by hand. */
const grouped = (key: string) => key.replace(/(.{4})(?=.)/g, '$1 ')

/**
 * The secret as text, for people who cannot scan the code. It wraps, so
 * all of it is on screen, and the button copies it without the spaces.
 */
function SetupKey({ value }: { value: string }) {
  const labelId = useId()
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      <span id={labelId} className="text-label">
        Setup key
      </span>
      <p
        aria-labelledby={labelId}
        className="w-full rounded-control border border-border-strong bg-surface-muted px-3 py-2 font-mono text-body-sm break-words text-fg select-all"
      >
        {grouped(value)}
      </p>
      <Button variant="ghost" size="sm" onClick={copy}>
        {status === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
        Copy the key
      </Button>
      <span aria-live="polite" className="sr-only">
        {status === 'copied' && 'Copied'}
        {status === 'failed' && 'Copy failed. Select the key and copy it.'}
      </span>
    </div>
  )
}

/** How a setup starts without the password step. */
export type StartWithoutPassword = () => Promise<
  ({ ok: true } & AuthenticatorSetup) | { ok: false; message: string }
>

/**
 * Sets up an authenticator app: confirm the password, scan the code or
 * type the key, then prove the app works with its first code. The
 * second factor only counts once that code has been accepted.
 *
 * `startWithoutPassword` replaces the password step, for someone who
 * has no password to type: a visitor of the demo who started as a new
 * customer (src/components/demo/DemoAuthenticatorSetup.tsx).
 */
export function AuthenticatorSetupFlow({
  startWithoutPassword,
}: {
  startWithoutPassword?: StartWithoutPassword
} = {}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [step, setStep] = useState<Step>({ name: 'idle' })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const codeInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)

  const start = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError(null)
    const result = await authClient.authenticator.start(password)
    setPending(false)
    if (!result.ok) return setError(result.message)
    setPassword('')
    setStep({ name: 'scan', uri: result.uri, manualKey: result.manualKey })
  }

  const confirm = async (value: string) => {
    if (pending || value.length !== 6) return
    setPending(true)
    setError(null)
    const result = await authClient.authenticator.confirm(value)
    if (!result.ok) {
      setPending(false)
      setCode('')
      setError(result.message)
      requestAnimationFrame(() => codeInput.current?.focus())
      return
    }
    // Confirming replaces the session, so what this tab knew about
    // step-up belonged to the old one. What it had cached about the
    // person is out of date too: they have a second factor now.
    stepUpStore.clear()
    await queryClient.invalidateQueries()
    // The page reads the new state from the server
    router.refresh()
  }

  const startDirectly = async (begin: StartWithoutPassword) => {
    if (pending) return
    setPending(true)
    setError(null)
    const result = await begin()
    setPending(false)
    if (!result.ok) return setError(result.message)
    setStep({ name: 'scan', uri: result.uri, manualKey: result.manualKey })
  }

  // The code field appears once the key is shown, and takes the focus
  // then, however the setup started
  const scanning = step.name === 'scan'
  useEffect(() => {
    if (scanning) codeInput.current?.focus()
  }, [scanning])

  if (step.name === 'idle') {
    return (
      <div className="flex flex-col items-start gap-2">
        <Button
          loading={pending}
          onClick={() => {
            if (startWithoutPassword) {
              void startDirectly(startWithoutPassword)
              return
            }
            setStep({ name: 'password' })
            // The field appears because of this click, so it takes the focus
            requestAnimationFrame(() => passwordInput.current?.focus())
          }}
        >
          Set up an authenticator app
        </Button>
        {error && (
          <p role="alert" className="text-body-sm text-danger-100">
            {error}
          </p>
        )}
      </div>
    )
  }

  if (step.name === 'password') {
    return (
      <form
        noValidate
        onSubmit={start}
        className="flex max-w-sm flex-col gap-4"
      >
        <Field
          label="Your password"
          hint="We ask again before changing how you sign in."
          error={error ? <span role="alert">{error}</span> : undefined}
        >
          <PasswordInput
            ref={passwordInput}
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value)
              if (error) setError(null)
            }}
          />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" loading={pending} disabled={!password}>
            Continue
          </Button>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setStep({ name: 'idle' })
              setPassword('')
              setError(null)
            }}
          >
            Cancel
          </Button>
        </div>
      </form>
    )
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        void confirm(code)
      }}
    >
      <ol className="flex flex-col gap-6">
        <li className="flex flex-col gap-3">
          <p className="text-label">1. Add Acme to your authenticator app</p>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <QrCode
              value={step.uri}
              label="QR code to add Acme to your authenticator app"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <p className="text-body-sm text-fg-muted">
                Scan the code with the app. If you cannot scan it, type this key
                into the app instead.
              </p>
              <SetupKey value={step.manualKey} />
            </div>
          </div>
        </li>
        <li className="flex flex-col gap-3">
          <p className="text-label">2. Enter the code the app shows</p>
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
              onComplete={(value) => void confirm(value)}
              readOnly={pending}
            />
          </Field>
        </li>
      </ol>
      <div className="flex gap-2">
        <Button type="submit" loading={pending} disabled={code.length !== 6}>
          Turn it on
        </Button>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setStep({ name: 'idle' })
            setCode('')
            setError(null)
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
