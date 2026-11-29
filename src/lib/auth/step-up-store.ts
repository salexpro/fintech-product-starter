import type { StepUpScope } from '~domain/step-up/policy'

import type { StepUpGrantInfo, StepUpOutcome } from './step-up-ui'

/**
 * What the browser remembers about step-up: which scopes the person
 * verified for, and until when. It exists for one reason, so the
 * interface does not ask twice.
 *
 * It is a note, not a credential. The grant lives on the server, and
 * the server checks it on every protected request whatever this store
 * says. A wrong note costs one extra prompt and nothing else.
 *
 * It lives in memory only. It is never written to localStorage, a
 * cookie or the URL, and a reload starts empty.
 */
export interface StepUpStore {
  /** Whether a grant for the scope is known and has time left. */
  has(scope: StepUpScope): boolean
  remember(grant: StepUpGrantInfo): void
  /** Drops what is known about a scope, when the server says otherwise. */
  forget(scope: StepUpScope): void
  /** Notes that a protected write went through, which ends a single-use grant. */
  spent(scope: StepUpScope): void
  /** Drops everything, at sign-out. */
  clear(): void
  /**
   * Runs `prompt` unless one for the same scope is already open, in
   * which case the caller joins it. Two requests that are challenged
   * together then show one dialog, not two.
   */
  promptOnce(
    scope: StepUpScope,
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

export function createStepUpStore(
  options: { now?: () => number } = {}
): StepUpStore {
  const now = options.now ?? (() => Date.now())
  const grants = new Map<StepUpScope, StepUpGrantInfo>()
  const open = new Map<StepUpScope, Promise<StepUpOutcome>>()
  const listeners = new Set<() => void>()
  let version = 0

  const changed = () => {
    version += 1
    for (const listener of listeners) listener()
  }

  return {
    has(scope) {
      const grant = grants.get(scope)
      return (
        grant !== undefined && grant.expiresAt.getTime() - MARGIN_MS > now()
      )
    },

    remember(grant) {
      grants.set(grant.scope, grant)
      changed()
    },

    forget(scope) {
      if (grants.delete(scope)) changed()
    },

    spent(scope) {
      if (grants.get(scope)?.singleUse) this.forget(scope)
    },

    clear() {
      if (grants.size === 0) return
      grants.clear()
      changed()
    },

    promptOnce(scope, prompt) {
      const running = open.get(scope)
      if (running) return running
      const started = prompt().finally(() => {
        open.delete(scope)
      })
      open.set(scope, started)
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
