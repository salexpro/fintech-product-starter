'use client'

import { useMutation } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'

import { StepUpButton } from '@acme/ui'
import { ErrorWords } from '~components/auth/ErrorWords'
import { api } from '~lib/api/client'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { sendWrite } from '~lib/api/write'
import { stepUpStore } from '~lib/auth/step-up-store'
import { getStepUpUi, isStepUpCancelled } from '~lib/auth/step-up-ui'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

const ROUTE = '/api/v1/me/sessions/revoke-others'
// From the generated allowlist: if the route loses its guard, or is
// renamed, this line stops compiling.
const scope = stepUpScopeFor(ROUTE, 'post')

/**
 * Signs out every other session of the person, behind step-up.
 *
 * The flow, end to end: the request goes out, the server answers 403
 * STEP_UP_REQUIRED, the dialog asks for a code, and the same request
 * goes out again under the same idempotency key. The result on screen
 * is what the server returned, never a guess.
 */
export function OtherSessions() {
  // One set of keys for as long as this card is on screen
  const [keys] = useState(() => createIdempotencyKeys<Record<string, never>>())
  const [verifying, setVerifying] = useState(false)

  // Re-render when the tab learns of a grant, or forgets one
  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )
  const verified = stepUpStore.has(scope)

  const revoke = useMutation({
    ...writePolicy('revokeOtherSessions'),
    mutationFn: () =>
      sendWrite({
        keys,
        request: {},
        scope,
        // Shows the spinner on the button while the dialog is open
        ui: {
          prompt: async (challenge) => {
            setVerifying(true)
            try {
              return await getStepUpUi().prompt(challenge)
            } finally {
              setVerifying(false)
            }
          },
        },
        send: async (header) => {
          const { data } = await api.POST(ROUTE, { params: { header } })
          return data
        },
      }),
  })

  const cancelled = isStepUpCancelled(revoke.error)
  const count = revoke.data?.revoked

  return (
    <div className="flex flex-col items-start gap-3">
      <StepUpButton
        variant="outline"
        verified={verified}
        verifying={verifying}
        loading={revoke.isPending}
        onClick={() => revoke.mutate()}
      >
        Sign out other sessions
      </StepUpButton>
      <p aria-live="polite" className="text-body-sm text-fg-muted empty:-mt-3">
        {revoke.isSuccess &&
          count !== undefined &&
          (count === 0
            ? 'There were no other sessions. This one stays signed in.'
            : `Signed out ${count} other ${count === 1 ? 'session' : 'sessions'}. This one stays signed in.`)}
        {cancelled && 'Nothing was changed.'}
      </p>
      {revoke.isError && !cancelled && (
        <p role="alert" className="text-body-sm text-danger-100">
          <ErrorWords error={revoke.error} />
        </p>
      )}
    </div>
  )
}
