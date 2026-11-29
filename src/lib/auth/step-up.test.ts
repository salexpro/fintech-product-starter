import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { operations } from '~lib/api/operations.gen'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'
import { sendWrite } from '~lib/api/write'
import type { StepUpScope } from '~domain/step-up/policy'

import { createStepUpStore } from './step-up-store'
import {
  getStepUpUi,
  registerStepUpUi,
  StepUpCancelledError,
  StepUpUiMissingError,
  type StepUpOutcome,
  type StepUpUi,
} from './step-up-ui'
import {
  ensureStepUp,
  stepUpScopeFor,
  stepUpScopeOfOperation,
  withStepUp,
} from './with-step-up'

const scope: StepUpScope = 'security:change'

const challenge = (forScope: string = scope) =>
  new ApiError(403, {
    type: 'about:blank',
    title: 'Forbidden',
    status: 403,
    code: 'STEP_UP_REQUIRED',
    scope: forScope,
  })

const grant = (
  patch: { scope?: StepUpScope; singleUse?: boolean; inSeconds?: number } = {},
  from = Date.now()
) => ({
  scope: patch.scope ?? scope,
  singleUse: patch.singleUse ?? false,
  expiresAt: new Date(from + (patch.inSeconds ?? 600) * 1000),
})

/** A prompt the test answers. */
function fakeUi(
  outcome: StepUpOutcome = { status: 'verified', grant: grant() }
) {
  const prompt = vi.fn(async () => outcome)
  return { ui: { prompt } satisfies StepUpUi, prompt }
}

describe('the step-up store', () => {
  it('knows a grant until shortly before it expires', () => {
    let now = 0
    const store = createStepUpStore({ now: () => now })
    expect(store.has(scope)).toBe(false)

    store.remember(grant({ inSeconds: 600 }, 0))
    expect(store.has(scope)).toBe(true)
    now = 594_000
    expect(store.has(scope)).toBe(true)
    // Five seconds early, so a request does not arrive too late
    now = 595_000
    expect(store.has(scope)).toBe(false)
  })

  it('keeps scopes apart', () => {
    const store = createStepUpStore()
    store.remember(grant())
    expect(store.has('ops:role:assign')).toBe(false)
  })

  it('forgets a scope, and everything', () => {
    const store = createStepUpStore()
    store.remember(grant())
    store.remember(grant({ scope: 'ops:role:assign' }))
    store.forget(scope)
    expect(store.has(scope)).toBe(false)
    expect(store.has('ops:role:assign')).toBe(true)
    store.clear()
    expect(store.has('ops:role:assign')).toBe(false)
  })

  it('ends a single-use grant when a write went through, and keeps the others', () => {
    const store = createStepUpStore()
    store.remember(grant({ scope: 'withdrawal:create', singleUse: true }))
    store.remember(grant())
    store.spent('withdrawal:create')
    store.spent(scope)
    expect(store.has('withdrawal:create')).toBe(false)
    expect(store.has(scope)).toBe(true)
  })

  it('opens one prompt for callers that ask together', async () => {
    const store = createStepUpStore()
    const finish: ((outcome: StepUpOutcome) => void)[] = []
    const prompt = vi.fn(
      () => new Promise<StepUpOutcome>((resolve) => finish.push(resolve))
    )

    const first = store.promptOnce(scope, prompt)
    const second = store.promptOnce(scope, prompt)
    const other = store.promptOnce('ops:role:assign', prompt)
    // One for the shared scope, one for the other
    expect(prompt).toHaveBeenCalledTimes(2)

    finish[0]({ status: 'cancelled' })
    finish[1]({ status: 'cancelled' })
    expect(await first).toEqual({ status: 'cancelled' })
    expect(await second).toEqual({ status: 'cancelled' })
    await other

    // Once it has closed, the next ask opens a new one
    void store.promptOnce(scope, prompt)
    expect(prompt).toHaveBeenCalledTimes(3)
  })

  it('tells subscribers when what it knows changes', () => {
    const store = createStepUpStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    const before = store.getSnapshot()

    store.remember(grant())
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).not.toBe(before)
    store.forget(scope)
    store.forget(scope)
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    store.remember(grant())
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('keeps nothing outside memory', () => {
    const storage = { setItem: vi.fn(), getItem: vi.fn() }
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('sessionStorage', storage)
    const store = createStepUpStore()
    store.remember(grant())
    store.has(scope)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.getItem).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('withStepUp', () => {
  it('returns the result when the server does not ask', async () => {
    const { ui, prompt } = fakeUi()
    const send = vi.fn(async () => 'done')
    expect(
      await withStepUp(send, { scope, ui, store: createStepUpStore() })
    ).toBe('done')
    expect(send).toHaveBeenCalledOnce()
    expect(prompt).not.toHaveBeenCalled()
  })

  it('prompts on a challenge, then sends the request once more', async () => {
    const { ui, prompt } = fakeUi()
    const store = createStepUpStore()
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(challenge())
      .mockResolvedValueOnce('done')

    expect(await withStepUp(send, { scope, ui, store })).toBe('done')
    expect(prompt).toHaveBeenCalledExactlyOnceWith({ scope })
    expect(send).toHaveBeenCalledTimes(2)
    expect(store.has(scope)).toBe(true)
  })

  it('retries once: a second challenge goes to the caller, with no second prompt', async () => {
    const { ui, prompt } = fakeUi()
    const again = challenge()
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(challenge())
      .mockRejectedValueOnce(again)

    await expect(
      withStepUp(send, { scope, ui, store: createStepUpStore() })
    ).rejects.toBe(again)
    expect(send).toHaveBeenCalledTimes(2)
    expect(prompt).toHaveBeenCalledOnce()
  })

  it('does not send again when the person closes the prompt', async () => {
    const { ui } = fakeUi({ status: 'cancelled' })
    const send = vi.fn<() => Promise<string>>().mockRejectedValue(challenge())

    const error = await withStepUp(send, {
      scope,
      ui,
      store: createStepUpStore(),
    }).catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(StepUpCancelledError)
    expect(error).toMatchObject({ scope })
    expect(send).toHaveBeenCalledOnce()
  })

  it('passes any other error on untouched, and does not prompt', async () => {
    const { ui, prompt } = fakeUi()
    const failures = [
      new ApiError(403, {
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        code: 'FORBIDDEN',
      }),
      new ApiError(500, null),
      new TypeError('Failed to fetch'),
    ]
    for (const failure of failures) {
      await expect(
        withStepUp(() => Promise.reject(failure), {
          scope,
          ui,
          store: createStepUpStore(),
        })
      ).rejects.toBe(failure)
    }
    expect(prompt).not.toHaveBeenCalled()
  })

  it('does not follow a challenge for another scope', async () => {
    const { ui, prompt } = fakeUi()
    const other = challenge('withdrawal:create')
    await expect(
      withStepUp(() => Promise.reject(other), {
        scope,
        ui,
        store: createStepUpStore(),
      })
    ).rejects.toBe(other)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('drops what the tab believed when the server challenges anyway', async () => {
    const store = createStepUpStore()
    store.remember(grant())
    const { ui } = fakeUi({ status: 'cancelled' })
    await withStepUp(() => Promise.reject(challenge()), {
      scope,
      ui,
      store,
    }).catch(() => {})
    expect(store.has(scope)).toBe(false)
  })

  it('forgets a single-use grant once the write went through', async () => {
    const store = createStepUpStore()
    const single = grant({ scope: 'withdrawal:create', singleUse: true })
    const { ui } = fakeUi({ status: 'verified', grant: single })
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(challenge('withdrawal:create'))
      .mockResolvedValueOnce('sent')

    await withStepUp(send, { scope: 'withdrawal:create', ui, store })
    expect(store.has('withdrawal:create')).toBe(false)
  })

  it('shows one prompt for two requests that are challenged together', async () => {
    const store = createStepUpStore()
    let finish: (outcome: StepUpOutcome) => void = () => {}
    const prompt = vi.fn(
      () => new Promise<StepUpOutcome>((resolve) => (finish = resolve))
    )
    const sender = () =>
      vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(challenge())
        .mockResolvedValueOnce('done')

    const both = Promise.all([
      withStepUp(sender(), { scope, ui: { prompt }, store }),
      withStepUp(sender(), { scope, ui: { prompt }, store }),
    ])
    await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
    finish({ status: 'verified', grant: grant() })

    expect(await both).toEqual(['done', 'done'])
    expect(prompt).toHaveBeenCalledOnce()
  })

  it('uses the prompt mounted on the page when none is passed', async () => {
    expect(() => getStepUpUi()).toThrow(StepUpUiMissingError)
    const { ui, prompt } = fakeUi()
    const unregister = registerStepUpUi(ui)
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(challenge())
      .mockResolvedValueOnce('done')

    await withStepUp(send, { scope, store: createStepUpStore() })
    expect(prompt).toHaveBeenCalledOnce()

    unregister()
    expect(() => getStepUpUi()).toThrow(StepUpUiMissingError)
  })
})

describe('ensureStepUp', () => {
  it('prompts when the tab knows of no grant, and remembers the answer', async () => {
    const store = createStepUpStore()
    const { ui, prompt } = fakeUi()
    await ensureStepUp(scope, { ui, store })
    await ensureStepUp(scope, { ui, store })
    // Asked once, not twice
    expect(prompt).toHaveBeenCalledOnce()
    expect(store.has(scope)).toBe(true)
  })

  it('throws when the person closes the prompt', async () => {
    const { ui } = fakeUi({ status: 'cancelled' })
    await expect(
      ensureStepUp(scope, { ui, store: createStepUpStore() })
    ).rejects.toBeInstanceOf(StepUpCancelledError)
  })
})

describe('sendWrite', () => {
  it('sends the retry after step-up under the same idempotency key', async () => {
    const keys = createIdempotencyKeys<{ roles: string[] }>()
    const { ui } = fakeUi()
    const sent: string[] = []
    const send = vi.fn(async (headers: { 'Idempotency-Key': string }) => {
      sent.push(headers['Idempotency-Key'])
      if (sent.length === 1) throw challenge()
      return 'done'
    })

    const result = await sendWrite({
      keys,
      request: { roles: ['auditor'] },
      scope,
      send,
      ui,
      store: createStepUpStore(),
    })

    expect(result).toBe('done')
    expect(sent).toHaveLength(2)
    expect(sent[1]).toBe(sent[0])
    // Released on success: the same content entered again is new
    expect(keys.keyFor({ roles: ['auditor'] })).not.toBe(sent[0])
  })

  it('keeps the key when the person cancels, so pressing again is the same request', async () => {
    const keys = createIdempotencyKeys<{ roles: string[] }>()
    const request = { roles: ['auditor'] }
    const sent: string[] = []
    const send = async (headers: { 'Idempotency-Key': string }) => {
      sent.push(headers['Idempotency-Key'])
      throw challenge()
    }

    await sendWrite({
      keys,
      request,
      scope,
      send,
      ...fakeUi({ status: 'cancelled' }),
      store: createStepUpStore(),
    }).catch(() => {})

    expect(keys.keyFor(request)).toBe(sent[0])
  })

  it('sends a write without a scope straight through', async () => {
    const keys = createIdempotencyKeys<object>()
    const send = vi.fn(async () => 'done')
    expect(await sendWrite({ keys, request: {}, send })).toBe('done')
    expect(send).toHaveBeenCalledOnce()
  })
})

describe('the generated allowlist', () => {
  it('gives the scope of a protected route', () => {
    expect(stepUpScopeFor('/api/v1/me/sessions/revoke-others', 'post')).toBe(
      'security:change'
    )
    expect(stepUpScopeFor('/api/ops/v1/users/{userId}/roles', 'post')).toBe(
      'ops:role:assign'
    )
  })

  it('agrees with the list of operations', () => {
    for (const [id, operation] of Object.entries(operations)) {
      const routes = stepUpRoutes as Record<string, Record<string, string>>
      const fromAllowlist =
        routes[operation.path]?.[operation.method.toLowerCase()] ?? null
      expect(fromAllowlist, id).toBe(operation.stepUp)
      expect(stepUpScopeOfOperation(id as keyof typeof operations)).toBe(
        operation.stepUp
      )
    }
  })
})
