'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { cn, InfoList, InfoRow, StepUpDialog } from '@acme/ui'
import { DemoCodeHelp } from '~components/demo/DemoCodeHelp'
import { STEP_UP_SCOPE_LABELS } from '~domain/step-up/policy'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { StepUpGrant, StepUpMethods } from '~lib/api/types'
import {
  answerWithPasskey,
  passkeyMessage,
  usePasskeySupport,
} from '~lib/auth/passkeys'
import {
  registerStepUpUi,
  type StepUpChallenge,
  type StepUpOutcome,
} from '~lib/auth/step-up-ui'

const methodsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/step-up/methods',
  {},
  readPolicy('listStepUpMethods')
)

const WHOLE_ADDRESS = /^0x[0-9a-f]{40}$/i

interface OpenPrompt {
  challenge: StepUpChallenge
  settle: (outcome: StepUpOutcome) => void
}

/**
 * The step-up prompt for Better Auth: this app's own dialog, with a
 * passkey for someone who has one, and a code from an authenticator app.
 *
 * It registers itself as the page's StepUpUi. When some code asks for a
 * verification, it opens the dialog, sends the proof to
 * POST /api/v1/step-up/verify and settles with what the server stored.
 * Mount it once, around everything that can trigger step-up.
 *
 * A code for one request goes to the server with that request, and the
 * dialog shows what it does: how much, and to whom.
 */
export function StepUpProvider({
  demoCodes = false,
  children,
}: {
  /**
   * Shows the demo's authenticator inside the dialog, under the code
   * field (DemoCodeHelp). The layout turns it on, in demo mode, for a
   * demo person who has an authenticator app.
   */
  demoCodes?: boolean
  children: ReactNode
}) {
  const queryClient = useQueryClient()
  const [prompt, setPrompt] = useState<OpenPrompt | null>(null)
  // Kept after closing, so the text does not change while the dialog
  // fades out
  const [shown, setShown] = useState<StepUpChallenge | null>(null)
  const current = useRef<OpenPrompt | null>(null)

  useEffect(() => {
    const unregister = registerStepUpUi({
      prompt: (challenge) =>
        new Promise<StepUpOutcome>((settle) => {
          // "No way to verify" is not remembered: the person may have
          // set up an authenticator since, here or in another tab
          const known = queryClient.getQueryData<StepUpMethods>(
            methodsQueryOptions.queryKey
          )
          if (known?.methods.length === 0) {
            void queryClient.invalidateQueries({
              queryKey: methodsQueryOptions.queryKey,
            })
          }
          // One prompt at a time. A newer one replaces the older.
          current.current?.settle({ status: 'cancelled' })
          const next = { challenge, settle }
          current.current = next
          setShown(challenge)
          setPrompt(next)
        }),
    })
    return () => {
      unregister()
      // The dialog goes with this page, so nobody can answer it any more.
      // Left open, it would be joined by the next request like it for ever
      current.current?.settle({ status: 'cancelled' })
      current.current = null
    }
  }, [queryClient])

  const methods = useQuery({ ...methodsQueryOptions, enabled: prompt !== null })

  const close = (outcome: StepUpOutcome) => {
    // Settling twice is harmless: a promise keeps its first answer
    current.current?.settle(outcome)
    current.current = null
    setPrompt(null)
  }

  const can = methods.data?.methods
  const withPasskey = usePasskeySupport(can?.includes('passkey') ?? false)
  // When the methods did not load, the code is worth a try
  const withCode = can?.includes('totp') ?? true
  const state = methods.isPending
    ? 'loading'
    : !withCode && !withPasskey
      ? 'unavailable'
      : 'ready'

  const wayToVerify = !withPasskey
    ? 'Enter the 6-digit code from your authenticator app'
    : withCode
      ? 'Use a passkey, or enter the 6-digit code from your authenticator app,'
      : 'Use a passkey'
  const approval = shown?.approval
  const whatFor = approval
    ? 'approve this and nothing else'
    : shown && STEP_UP_SCOPE_LABELS[shown.scope]

  /** The server has stored the grant: tell whoever asked for it. */
  const verified = (open: OpenPrompt, data: StepUpGrant | undefined) => {
    if (!data) throw new Error('No answer')
    open.settle({
      status: 'verified',
      grant: {
        scope: open.challenge.scope,
        expiresAt: new Date(data.expiresAt),
        singleUse: data.singleUse,
      },
    })
  }

  const verifyByPasskey = async () => {
    if (!prompt) return
    const { scope, request } = prompt.challenge
    const { data: start } = await api.POST('/api/v1/step-up/passkey/options', {
      body: { scope, request },
    })
    if (!start) throw new Error('No answer')
    const response = await answerWithPasskey(start.options)
    const { data } = await api.POST('/api/v1/step-up/verify', {
      body: {
        scope,
        request,
        method: 'passkey',
        challengeId: start.challengeId,
        response,
      },
    })
    verified(prompt, data)
  }

  return (
    <>
      {children}
      <StepUpDialog
        open={prompt !== null}
        onOpenChange={(open) => {
          if (!open) close({ status: 'cancelled' })
        }}
        state={state}
        title={approval?.title}
        details={
          approval && (
            <InfoList>
              {approval.facts.map(({ label, value }) => (
                <InfoRow
                  key={label}
                  label={label}
                  value={
                    // A whole address breaks rather than widen a phone, and
                    // each of its characters is as wide as the next, for a
                    // person who compares them
                    <span
                      className={cn(
                        '[overflow-wrap:anywhere]',
                        WHOLE_ADDRESS.test(value) && 'font-mono'
                      )}
                    >
                      {value}
                    </span>
                  }
                />
              ))}
            </InfoList>
          )
        }
        description={whatFor ? `${wayToVerify} to ${whatFor}.` : undefined}
        unavailable={
          <>
            You need an authenticator app for this.{' '}
            <Link
              href="/app/settings/security"
              className="text-brand-fg underline underline-offset-4 hover:no-underline"
              onClick={() => close({ status: 'cancelled' })}
            >
              Set one up in your security settings
            </Link>
            .
          </>
        }
        onUsePasskey={withPasskey ? verifyByPasskey : undefined}
        codeField={withCode || !withPasskey}
        describeError={passkeyMessage}
        codeHelp={
          demoCodes ? (field) => <DemoCodeHelp fill={field.fill} /> : undefined
        }
        onVerify={async (code) => {
          if (!prompt) return
          const { scope, request } = prompt.challenge
          const { data } = await api.POST('/api/v1/step-up/verify', {
            body: { scope, request, method: 'totp', code },
          })
          verified(prompt, data)
        }}
      />
    </>
  )
}
