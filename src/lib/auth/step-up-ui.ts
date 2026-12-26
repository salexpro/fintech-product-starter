import type { StepUpScope } from '~domain/step-up/policy'
import type { ApprovedRequest, StepUpGrant } from '~lib/api/types'

/**
 * The prompt that asks a person for a fresh second factor, as an
 * interface. The app's code calls `prompt` and waits. What the person
 * sees depends on the provider: with Better Auth it is this app's own
 * dialog and an authenticator code (src/components/auth/StepUpProvider),
 * with Auth0 or Clerk it would be the provider's screen.
 *
 * It mirrors `stepUp.verify` of the AuthAdapter on the server. By the
 * time `prompt` resolves with `verified`, the server holds a grant for
 * the scope. The browser gets a description of that grant and never the
 * grant itself.
 */
export interface StepUpChallenge {
  scope: StepUpScope
  /**
   * The one request the code is for, exactly as it will be sent. The
   * server ties the grant to it. There where the scope covers one request.
   */
  request?: ApprovedRequest
  /** The same in words. Without them the prompt names the scope. */
  approval?: StepUpApproval
}

/** What a person is about to approve, for them to check before the code. */
export interface StepUpApproval {
  /** What it does and how much, such as "Send 5.00 ACUSD". */
  title: string
  /** Who gets it, and what else they should see. */
  facts: readonly { label: string; value: string }[]
}

/** What the server said about the grant it stored. */
export interface StepUpGrantInfo {
  scope: StepUpScope
  expiresAt: Date
  /** Whether the first protected write spends it. */
  singleUse: boolean
}

export type StepUpOutcome =
  | { status: 'verified'; grant: StepUpGrantInfo }
  /** The person closed the prompt. */
  | { status: 'cancelled' }

/** The outcome of a code or a passkey the server took. */
export const verifiedBy = (
  scope: StepUpScope,
  { expiresAt, singleUse }: StepUpGrant
): StepUpOutcome => ({
  status: 'verified',
  grant: { scope, expiresAt: new Date(expiresAt), singleUse },
})

export interface StepUpUi {
  prompt(challenge: StepUpChallenge): Promise<StepUpOutcome>
}

/** The person closed the prompt, so the protected request was not sent again. */
export class StepUpCancelledError extends Error {
  override name = 'StepUpCancelledError'

  constructor(public readonly scope: StepUpScope) {
    super('Verification was cancelled')
  }
}

/** Nothing on this page can show the prompt. */
export class StepUpUiMissingError extends Error {
  override name = 'StepUpUiMissingError'

  constructor() {
    super('No step-up prompt is mounted on this page')
  }
}

export function isStepUpCancelled(
  error: unknown
): error is StepUpCancelledError {
  return error instanceof StepUpCancelledError
}

let mounted: StepUpUi | null = null

/**
 * Makes a prompt the one the page uses, and returns the function that
 * takes it away again. Called by the component that renders the prompt,
 * when it mounts.
 */
export function registerStepUpUi(ui: StepUpUi): () => void {
  mounted = ui
  return () => {
    if (mounted === ui) mounted = null
  }
}

/** The prompt of this page. */
export function getStepUpUi(): StepUpUi {
  if (!mounted) throw new StepUpUiMissingError()
  return mounted
}
