'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useId, useState } from 'react'

import { Button, InfoCard, RadioCard, RadioCardGroup } from '@acme/ui'
import {
  SANDBOX_CHECK_OUTCOMES,
  type SandboxCheckOutcome,
} from '~domain/onboarding/sandbox'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'

import { onboardingQueryKey } from './onboarding-query'

export interface SandboxCheckProps {
  reference: string
  /** `open` takes a pick. `picked` has one. `expired` ran out of time. */
  phase: 'open' | 'picked' | 'expired'
  outcome: SandboxCheckOutcome | null
}

const labelOf = (outcome: SandboxCheckOutcome) =>
  SANDBOX_CHECK_OUTCOMES.find((entry) => entry.outcome === outcome)?.label

/**
 * The mock provider's identity check. A real provider shows its own
 * page here and asks for a document and a selfie. The mock asks
 * nothing about the person: the visitor picks how the check ends, and
 * the panel says so plainly. The result reaches the application a few
 * seconds later, the way a real decision would.
 */
export function SandboxCheck({ reference, phase, outcome }: SandboxCheckProps) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [choice, setChoice] = useState<SandboxCheckOutcome | ''>('')
  const [keys] = useState(() =>
    createIdempotencyKeys<{ outcome: SandboxCheckOutcome }>()
  )
  const heading = useId()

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
      router.push('/app/onboarding')
    },
  })

  const back = (
    <Button asChild variant="outline" className="self-start">
      <Link href="/app/onboarding">Back to your application</Link>
    </Button>
  )

  return (
    <div className="flex flex-col gap-5">
      <InfoCard tone="warning" title="Sandbox: this is not a real check">
        This page stands in for the identity provider&apos;s own check. It reads
        no document and stores nothing about you. Pick how the check ends, and
        the app reacts as it would to a real provider.
      </InfoCard>

      {phase === 'picked' && outcome && (
        <>
          <p className="text-body text-fg">
            This check is finished. You picked: {labelOf(outcome)}. The result
            reaches your application in a few seconds.
          </p>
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
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (choice && !pick.isPending) pick.mutate({ outcome: choice })
          }}
        >
          <p id={heading} className="text-label text-fg">
            How should this check end?
          </p>
          <RadioCardGroup
            aria-labelledby={heading}
            value={choice}
            onValueChange={(value) => setChoice(value as SandboxCheckOutcome)}
            disabled={pick.isPending || pick.isSuccess}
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
          {pick.isError && (
            <p role="alert" className="text-body-sm text-danger-100">
              {errorMessage(pick.error)}
            </p>
          )}
          <Button
            type="submit"
            className="self-start"
            loading={pick.isPending || pick.isSuccess}
            disabled={!choice}
          >
            Finish the check
          </Button>
        </form>
      )}
    </div>
  )
}
