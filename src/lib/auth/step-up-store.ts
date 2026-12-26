import { canonicalJson } from '~domain/idempotency/hash'
import type { StepUpScope } from '~domain/step-up/policy'
import type { ApprovedRequest } from '~lib/api/types'

import type { StepUpGrantInfo, StepUpOutcome } from './step-up-ui'

/**
 * What the browser remembers about step-up: what the person verified for,
 * and until when. It exists for one reason, so the interface does not ask
 * twice.
 *
 * A grant for one request is remembered with that request. After a failed
 * send the same request goes out again without a new code, and one with
 * another amount asks for its own.
 *
 * It is a note, not a credential. The grant lives on the server, and
 * the server checks it on every protected request whatever this store
 * says. A wrong note costs one extra prompt and nothing else.
 *
 * It lives in memory only. It is never written to localStorage, a
 * cookie or the URL, and a reload starts empty.
 */
export interface StepUpStore {
  /**
   * Whether a grant for the scope is known and has time left. Where the
   * scope covers one request, name it: without one the answer is no.
   */
  has(scope: StepUpScope, request?: ApprovedRequest): boolean
  remember(grant: StepUpGrantInfo, request?: ApprovedRequest): void
  /** Drops what is known about a scope, when the server says otherwise. */
  forget(scope: StepUpScope): void
  /** Notes that a protected write went through, which ends a single-use grant. */
  spent(scope: StepUpScope): void
  /** Drops everything, at sign-out. */
  clear(): void
  /**
   * Runs `prompt` unless one for the same thing is already open, in
   * which case the caller joins it. Two requests that are challenged
   * together then show one dialog, not two. Two payments never share one.
   */
  promptOnce(
    target: { scope: StepUpScope; request?: ApprovedRequest },
    prompt: () => Promise<StepUpOutcome>
  ): Promise<StepUpOutcome>
  /** For useSyncExternalStore. */
  subscribe(listener: () => void): () => void
  /** Changes whenever the known grants change. */
  getSnapshot(): number
}

/**
 * A grant is treated as gone a little before it is. A request sent in
 * its last seconds would reach the server too late, and be challenged
 * anyway.
 */
const MARGIN_MS = 5_000

const keyOf = (scope: StepUpScope, request?: ApprovedRequest) =>
  request ? `${scope} ${canonicalJson(request)}` : scope

export function createStepUpStore(
  options: { now?: () => number } = {}
): StepUpStore {
  const now = options.now ?? (() => Date.now())
  const grants = new Map<string, StepUpGrantInfo>()
  const open = new Map<string, Promise<StepUpOutcome>>()
  const listeners = new Set<() => void>()
  let version = 0

  const changed = () => {
    version += 1
    for (const listener of listeners) listener()
  }
  const forget = (isGone: (grant: StepUpGrantInfo) => boolean) => {
    const gone = [...grants].filter(([, grant]) => isGone(grant))
    for (const [key] of gone) grants.delete(key)
    if (gone.length > 0) changed()
  }

  return {
    has(scope, request) {
      const grant = grants.get(keyOf(scope, request))
      return (
        grant !== undefined && grant.expiresAt.getTime() - MARGIN_MS > now()
      )
    },

    remember(grant, request) {
      grants.set(keyOf(grant.scope, request), grant)
      changed()
    },

    forget: (scope) => forget((grant) => grant.scope === scope),

    spent: (scope) =>
      forget((grant) => grant.scope === scope && grant.singleUse),

    clear: () => forget(() => true),

    promptOnce({ scope, request }, prompt) {
      const key = keyOf(scope, request)
      const running = open.get(key)
      if (running) return running
      const started = prompt().finally(() => {
        open.delete(key)
      })
      open.set(key, started)
      return started
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    getSnapshot: () => version,
  }
}

/** The store of this browser tab. */
export const stepUpStore = createStepUpStore()
