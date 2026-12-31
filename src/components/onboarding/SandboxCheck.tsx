'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleAlert } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'

import {
  Button,
  firstInvalidField,
  InfoCard,
  RadioCard,
  RadioCardGroup,
  useAnnounce,
  useFocusAfter,
} from '@acme/ui'
import { ErrorWords } from '~components/auth/ErrorWords'
import { AppLink as Link } from '~components/app/AppLink'
import {
  SANDBOX_CHECK_OUTCOMES,
  type SandboxCheckOutcome,
} from '~domain/onboarding/sandbox'
import { forgetOldPages } from '~lib/after-write'
import { api } from '~lib/api/client'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'

import { onboardingQueryKey } from './onboarding-query'

export interface SandboxCheckProps {
  reference: string
  /** `open` takes a pick. `picked` has one. `expired` ran out of time. */
  phase: 'open' | 'picked' | 'expired'
  outcome: SandboxCheckOutcome | null
  /** When the provider has the result of the pick, as an ISO string. */
  resultAt: string | null
  /** Whether it had the result by the time the server drew the page. */
  resultReady: boolean
}

const labelOf = (outcome: SandboxCheckOutcome) =>
  SANDBOX_CHECK_OUTCOMES.find((entry) => entry.outcome === outcome)?.label

/**
 * Whether the result of a pick is ready: as the server saw it when it
 * drew the page, then by the browser's clock once `resultAt` passes,
 * so the page never says "in a few seconds" after the result is there.
 */
function useResultReady(resultAt: string | null, readyOnServer: boolean) {
  const [ready, setReady] = useState(readyOnServer)
  useEffect(() => {
    if (ready || resultAt === null) return
    const wait = Math.max(0, Date.parse(resultAt) - Date.now())
    const timer = setTimeout(() => setReady(true), wait)
    return () => clearTimeout(timer)
  }, [ready, resultAt])
  return ready
}

/** What the page says about a pick, before and after its result. */
function pickedText(outcome: SandboxCheckOutcome, ready: boolean): string {
  if (outcome === 'expire') {
    // Never finished, so never "finished"
    return ready
      ? 'This check has closed because it was not finished in time.'
      : 'You let this check run out. It closes in a few seconds, as one nobody finished would.'
  }
  const picked = `This check is finished. You picked: ${labelOf(outcome)}.`
  return ready
    ? `${picked} The result is ready. Go back to your application to see where it stands.`
    : `${picked} The provider is deciding. The result is ready in a few seconds.`
}

/**
 * The mock provider's identity check. A real provider shows its own
 * page here and asks for a document and a selfie. The mock asks
 * nothing about the person: the visitor picks how the check ends, and
 * the panel says so plainly. The result reaches the application a few
 * seconds later, the way a real decision would.
 */
export function SandboxCheck({
  reference,
  phase,
  outcome,
  resultAt,
  resultReady,
}: SandboxCheckProps) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [choice, setChoice] = useState<SandboxCheckOutcome | ''>('')
  // Set when the person presses the button before they picked
  const [unpicked, setUnpicked] = useState(false)
  const [keys] = useState(() =>
    createIdempotencyKeys<{ outcome: SandboxCheckOutcome }>()
  )
  // One pick at a time, even for two presses in one frame
  const { guard, inFlight } = useSubmitGuard()
  const ready = useResultReady(resultAt, resultReady)
  const announce = useAnnounce()
  const focusAfter = useFocusAfter()
  const form = useRef<HTMLFormElement>(null)

  // The result arrives while the person looks at the page: say so
  // through the screen's live region. Not on the first render, where
  // the words are on the page already.
  const said = useRef(ready)
  useEffect(() => {
    if (ready === said.current || !outcome) return
    said.current = ready
    announce(pickedText(outcome, ready))
  }, [ready, outcome, announce])
  const heading = useId()
  const unpickedId = useId()

  const pick = useMutation({
    ...writePolicy('chooseSandboxOutcome', reference),
    mutationFn: (request: { outcome: SandboxCheckOutcome }) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(
          '/api/v1/onboarding/sandbox/{reference}',
          { params: { path: { reference }, header }, body: request }
        )
        return data
      }),
    onSuccess: () => {
      // The onboarding page would show what it held before the check,
      // which still offers to finish it, until its next poll. Dropped,
      // the page starts from the answer the server renders for it.
      queryClient.removeQueries({ queryKey: onboardingQueryKey })
      forgetOldPages()
      router.push('/app/onboarding')
    },
  })

  const back = (
    <Button asChild variant="outline" className="self-start">
      <Link href="/app/onboarding">Back to your application</Link>
    </Button>
  )

  return (
    <div className="flex flex-col gap-6">
      <InfoCard tone="warning" title="Sandbox: this is not a real check">
        This page stands in for the identity provider&apos;s own check. It reads
        no document and stores nothing about you. Pick how the check ends, and
        the app reacts as it would to a real provider.
      </InfoCard>

      {phase === 'picked' && outcome && (
        <>
          <p className="text-body text-fg">{pickedText(outcome, ready)}</p>
          {back}
        </>
      )}

      {phase === 'expired' && (
        <>
          <p className="text-body text-fg">
            This check has closed because it was not finished in time.
          </p>
          {back}
        </>
      )}

      {phase === 'open' && (
        <form
          ref={form}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!choice) {
              setUnpicked(true)
              // To the choices, where the answer is missing
              focusAfter(() => firstInvalidField(form.current))
              return
            }
            // A failure shows below, from the mutation's own state
            void guard(() => pick.mutateAsync({ outcome: choice })).catch(
              () => {}
            )
          }}
        >
          <p id={heading} className="text-label text-fg">
            How should this check end?
          </p>
          <RadioCardGroup
            aria-labelledby={heading}
            aria-required
            className="aria-invalid:[&_[role=radio]]:border-danger-100"
            aria-invalid={unpicked || undefined}
            aria-describedby={unpicked ? unpickedId : undefined}
            value={choice}
            onValueChange={(value) => {
              setChoice(value as SandboxCheckOutcome)
              setUnpicked(false)
            }}
            disabled={inFlight || pick.isPending || pick.isSuccess}
          >
            {SANDBOX_CHECK_OUTCOMES.map((entry) => (
              <RadioCard
                key={entry.outcome}
                value={entry.outcome}
                title={entry.label}
                description={entry.description}
              />
            ))}
          </RadioCardGroup>
          {unpicked && (
            // Drawn as a field's error is
            <p
              id={unpickedId}
              className="flex items-start gap-1 text-caption text-danger-100"
            >
              <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
              <span role="alert">Pick how the check ends</span>
            </p>
          )}
          {pick.isError && (
            <p role="alert" className="text-body-sm text-danger-100">
              <ErrorWords error={pick.error} />
            </p>
          )}
          <Button
            type="submit"
            className="self-start"
            // Never disabled for a missing pick: pressed, it says what
            // is missing, and it stays in the tab order
            loading={inFlight || pick.isPending || pick.isSuccess}
          >
            Finish the check
          </Button>
        </form>
      )}
    </div>
  )
}
