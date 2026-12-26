'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from 'react'

import {
  Button,
  ContentState,
  Field,
  OTPInput,
  PasswordInput,
  Skeleton,
} from '@acme/ui'
import { readBackupCode } from '~domain/recovery/backup-codes'
import {
  PASSWORD_MIN_LENGTH,
  recoveryHoldNote,
} from '~domain/recovery/recovery'
import { api } from '~lib/api/client'
import { errorMessage, isApiError } from '~lib/api/errors'
import { AFTER_SIGN_IN, FORGOT_PASSWORD_PATH } from '~lib/auth/paths'

import { AuthCard } from './AuthCard'
import { BackupCodeField } from './BackupCodeForm'
import { NewAppStep } from './NewAppStep'

const isDead = (error: unknown) =>
  isApiError(error) && error.code === 'PASSWORD_LINK_NOT_GOOD'

const noChange = () => () => {}
/** What follows the # in the link. The server is never sent it. */
const readToken = () => window.location.hash.slice(1)

/**
 * What this tab knows of a link that has set a password. It works once, so
 * after a reload the server says of it what it says of any dead link. The
 * token in here is worth nothing any more.
 */
const CHANGED_WITH = 'acme:password-changed-with'
/** What comes next: setting up another app, saving its codes, or nothing. */
const CHANGES = ['needs_app', 'app_on', 'done'] as const
type Changed = (typeof CHANGES)[number]

const rememberChange = (token: string, next: Changed) => {
  try {
    sessionStorage.setItem(CHANGED_WITH, `${next}:${token}`)
  } catch {
    // Nothing is kept in this browser. Then a reload finds a dead link
  }
}
const readChange = (): Changed | null => {
  const token = readToken()
  if (!token) return null
  try {
    const kept = sessionStorage.getItem(CHANGED_WITH)
    return CHANGES.find((next) => kept === `${next}:${token}`) ?? null
  } catch {
    return null
  }
}

/** What there is to see until the app opens, and after a reload. */
function PasswordChanged({ isAppOn }: { isAppOn: boolean }) {
  return (
    <AuthCard title="Your password is changed">
      <div className="flex flex-col gap-5">
        <p role="status" className="text-body">
          Every other session has ended. The link you came with has done its
          work.
        </p>
        {isAppOn && (
          <p className="text-body">
            Your new app is on. If you have not saved its backup codes, make new
            ones on the{' '}
            <Link
              href="/app/settings/security"
              className="text-brand-fg underline underline-offset-4 hover:no-underline"
            >
              Security page
            </Link>
            .
          </p>
        )}
        <Button asChild fullWidth>
          <Link href={AFTER_SIGN_IN}>Go to your account</Link>
        </Button>
      </div>
    </AuthCard>
  )
}

/** The link was used, is too old, or was cut in two by a mail program. */
function DeadLink() {
  return (
    <div className="flex flex-col gap-5">
      <p role="alert" className="text-body">
        This link does not work any more. A link works once, and not for long.
      </p>
      <Button asChild fullWidth>
        <Link href={FORGOT_PASSWORD_PATH}>Ask for a new link</Link>
      </Button>
    </div>
  )
}

/** The page a link leads to: a new password, and a code where there is one. */
export function NewPasswordForm({ holdHours }: { holdHours: number }) {
  // Null on the server, which does not get to see it
  const token = useSyncExternalStore(noChange, readToken, () => null)
  const changed = useSyncExternalStore(noChange, readChange, () => null)
  const router = useRouter()
  // The codes of the new app stay on the screen until they are saved, whatever
  // the tab remembers by then
  const [hasCodesToSave, setHasCodesToSave] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [method, setMethod] = useState<'totp' | 'backup_code'>('totp')
  const [missing, setMissing] = useState<'password' | 'code' | null>(null)

  const link = useQuery({
    queryKey: ['password-link', token],
    enabled: Boolean(token) && changed === null,
    staleTime: Infinity,
    retry: (failures, error) => failures < 2 && !isApiError(error),
    queryFn: async () => {
      const { data } = await api.POST('/api/v1/recovery/password-link/read', {
        body: { token: token! },
      })
      return data!
    },
  })
  const needsCode = link.data?.needsCode ?? false

  const enter = () => {
    // The layouts read the new session cookie on the server
    router.replace(AFTER_SIGN_IN)
    router.refresh()
  }

  const change = useMutation({
    mutationFn: async () => {
      const { data } = await api.POST('/api/v1/recovery/password', {
        body: {
          token: token!,
          password,
          ...(needsCode && { proof: { method, code } }),
        },
      })
      return data!
    },
    onSuccess: ({ needsAuthenticator }) => {
      rememberChange(token!, needsAuthenticator ? 'needs_app' : 'done')
      if (!needsAuthenticator) enter()
    },
    onError: () => setCode(''),
  })

  const card = (content: ReactNode) => (
    <AuthCard title="Set a new password">{content}</AuthCard>
  )

  const needsApp = change.data?.needsAuthenticator ?? changed === 'needs_app'
  if (needsApp || hasCodesToSave) {
    return (
      <NewAppStep
        hasNewPassword
        onAppOn={() => {
          setHasCodesToSave(true)
          rememberChange(token!, 'app_on')
        }}
        onDone={() => {
          rememberChange(token!, 'done')
          enter()
        }}
      />
    )
  }
  if (change.data || changed) {
    return <PasswordChanged isAppOn={changed === 'app_on'} />
  }
  if (token === '' || isDead(link.error) || isDead(change.error)) {
    return card(<DeadLink />)
  }
  if (!link.data) {
    return card(
      <ContentState
        status={link.isError ? 'error' : 'loading'}
        minHeight={200}
        loading={<Skeleton className="h-48 w-full" />}
        loadingLabel="Checking the link"
        error={{
          title: 'The link could not be checked',
          description: errorMessage(link.error),
          onRetry: () => void link.refetch(),
        }}
      />
    )
  }

  const hasCode =
    method === 'totp' ? /^\d{6}$/.test(code) : readBackupCode(code) !== null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (change.isPending) return
    if (password.length < PASSWORD_MIN_LENGTH) return setMissing('password')
    if (needsCode && !hasCode) return setMissing('code')
    setMissing(null)
    change.mutate()
  }

  const refusal = change.isError ? errorMessage(change.error) : null
  // A wrong code is said at the code, and anything else above the button
  const isAboutCode =
    isApiError(change.error) && change.error.code === 'RECOVERY_CODE_WRONG'
  const codeError =
    missing === 'code'
      ? method === 'totp'
        ? 'Enter the 6 digits your app shows.'
        : 'A backup code has ten letters and digits.'
      : isAboutCode
        ? refusal
        : null
  const onCode = (value: string) => {
    setCode(value)
    if (missing === 'code') setMissing(null)
    if (change.isError) change.reset()
  }

  return card(
    <form noValidate className="flex flex-col gap-5" onSubmit={submit}>
      <Field
        label="New password"
        hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        error={
          missing === 'password' ? (
            <span role="alert">
              Use at least {PASSWORD_MIN_LENGTH} characters.
            </span>
          ) : undefined
        }
      >
        <PasswordInput
          autoComplete="new-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value)
            if (missing === 'password') setMissing(null)
          }}
        />
      </Field>
      {needsCode && (
        <div className="flex flex-col items-start gap-2">
          {method === 'totp' ? (
            <Field
              label="Authenticator code"
              hint="The new password counts only with it."
              error={
                codeError ? <span role="alert">{codeError}</span> : undefined
              }
            >
              <OTPInput
                value={code}
                onValueChange={onCode}
                readOnly={change.isPending}
              />
            </Field>
          ) : (
            <BackupCodeField
              takesFocus
              value={code}
              onChange={onCode}
              error={codeError}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={change.isPending}
            onClick={() => {
              setMethod(method === 'totp' ? 'backup_code' : 'totp')
              onCode('')
            }}
          >
            {method === 'totp'
              ? 'Use a backup code'
              : 'Use the authenticator app'}
          </Button>
        </div>
      )}
      <p className="text-body-sm text-fg-muted">
        {recoveryHoldNote(holdHours)}
      </p>
      {refusal && !isAboutCode && (
        <p role="alert" className="text-body-sm text-danger-100">
          {refusal}
        </p>
      )}
      <Button type="submit" size="lg" fullWidth loading={change.isPending}>
        Set new password
      </Button>
    </form>
  )
}
