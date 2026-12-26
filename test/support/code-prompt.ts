import { afterEach, beforeEach, vi } from 'vitest'

import type { StepUpScope } from '~domain/step-up/policy'
import { stepUpStore } from '~lib/auth/step-up-store'
import {
  registerStepUpUi,
  type StepUpChallenge,
  type StepUpOutcome,
} from '~lib/auth/step-up-ui'

/** What the server answers to a write that needs a fresh code first. */
export const wantsCode = (scope: StepUpScope): Response =>
  new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'Forbidden',
      status: 403,
      code: 'STEP_UP_REQUIRED',
      detail: 'Verify it is you.',
      scope,
    }),
    { status: 403, headers: { 'content-type': 'application/problem+json' } }
  )

/**
 * Stands in for the dialog that asks for a code, in every test of the file
 * or the block it is called in. It says yes, and keeps what it was asked.
 */
export function answersPrompts() {
  const prompt = vi.fn(
    async ({ scope }: StepUpChallenge): Promise<StepUpOutcome> => ({
      status: 'verified',
      grant: {
        scope,
        expiresAt: new Date(Date.now() + 300_000),
        singleUse: true,
      },
    })
  )
  let unregister = () => {}
  beforeEach(() => {
    prompt.mockClear()
    stepUpStore.clear()
    unregister = registerStepUpUi({ prompt })
  })
  afterEach(() => unregister())
  return prompt
}
