import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { operations } from '~lib/api/operations.gen'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'
import { sendWrite } from '~lib/api/write'
import type { ApprovedRequest } from '~lib/api/types'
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
  approving,
  ensureStepUp,
  stepUpScopeFor,
  stepUpScopeOfOperation,
  withStepUp,
} from './with-step-up'

/** One whose code covers a short session of changes. */
const scope: StepUpScope = 'security:change'

/** One whose code covers one request, and two requests it guards. */
const sending: StepUpScope = 'withdrawal:create'
const payment = (amount: string): ApprovedRequest => ({
  body: { amount, destinationId: 'dst_1' },
})
const five = payment('5.00')
const six = payment('6.00')

/** The server's answer when no grant covers a request, as the client throws it. */
const challenge = (forScope: string = scope, refused?: ApprovedRequest) => {
  const error = new ApiError(403, {
    type: 'about:blank',
    title: 'Forbidden',
    status: 403,
    code: 'STEP_UP_REQUIRED',
    scope: forScope,
  })
  error.refusedRequest = refused
  return error
}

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
    expect(store.has('webhook:manage')).toBe(false)
  })

  it('keeps requests apart, and knows one however it was put together', () => {
    const store = createStepUpStore()
    store.remember(grant({ scope: sending, singleUse: true }), five)
    expect(store.has(sending, payment('5.00'))).toBe(true)
    expect(
      store.has(sending, {
        body: { destinationId: 'dst_1', amount: '5.00' },
      })
    ).toBe(true)
    // Another amount needs its own code, and so does no request at all
    expect(store.has(sending, six)).toBe(false)
    expect(store.has(sending)).toBe(false)
  })

  it('forgets a scope, and everything', () => {
    const store = createStepUpStore()
    store.remember(grant())
    store.remember(grant({ scope: 'webhook:manage' }))
    store.forget(scope)
    expect(store.has(scope)).toBe(false)
    expect(store.has('webhook:manage')).toBe(true)
    store.clear()
    expect(store.has('webhook:manage')).toBe(false)
  })

  it('ends a single-use grant when a write went through, and keeps the others', () => {
    const store = createStepUpStore()
    store.remember(grant({ scope: sending, singleUse: true }), five)
    store.remember(grant())
    store.spent(sending)
    store.spent(scope)
    expect(store.has(sending, five)).toBe(false)
    expect(store.has(scope)).toBe(true)
  })

  it('opens one prompt for callers that ask together', async () => {
    const store = createStepUpStore()
    const finish: ((outcome: StepUpOutcome) => void)[] = []
    const prompt = vi.fn(
      () => new Promise<StepUpOutcome>((resolve) => finish.push(resolve))
    )

    const first = store.promptOnce({ scope }, prompt)
    const second = store.promptOnce({ scope }, prompt)
    const other = store.promptOnce({ scope: 'webhook:manage' }, prompt)
    // One for the shared scope, one for the other
    expect(prompt).toHaveBeenCalledTimes(2)

    finish[0]({ status: 'cancelled' })
    finish[1]({ status: 'cancelled' })
    expect(await first).toEqual({ status: 'cancelled' })
    expect(await second).toEqual({ status: 'cancelled' })
    await other

    // Once it has closed, the next ask opens a new one
    void store.promptOnce({ scope }, prompt)
    expect(prompt).toHaveBeenCalledTimes(3)
  })

  it('never answers for one payment with the prompt of another', async () => {
    const store = createStepUpStore()
    const finish: ((outcome: StepUpOutcome) => void)[] = []
    const prompt = vi.fn(
      () => new Promise<StepUpOutcome>((resolve) => finish.push(resolve))
    )

    const first = store.promptOnce({ scope: sending, request: five }, prompt)
    const same = store.promptOnce(
      { scope: sending, request: payment('5.00') },
      prompt
    )
    const other = store.promptOnce({ scope: sending, request: six }, prompt)
    expect(prompt).toHaveBeenCalledTimes(2)

    const yes: StepUpOutcome = {
      status: 'verified',
      grant: grant({ scope: sending, singleUse: true }),
    }
    finish[0](yes)
    finish[1]({ status: 'cancelled' })
    expect(await first).toEqual(yes)
    expect(await same).toEqual(yes)
    expect(await other).toEqual({ status: 'cancelled' })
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

  it('asks for the very request the server turned away, and says it in words', async () => {
    const { ui, prompt } = fakeUi({
      status: 'verified',
      grant: grant({ scope: sending, singleUse: true }),
    })
    const store = createStepUpStore()
    const approval = {
      title: 'Send 5.00 ACUSD',
      facts: [{ label: 'To', value: 'My wallet' }],
    }
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(challenge(sending, five))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await withStepUp(send, { scope: sending, approval, ui, store }).catch(
      () => {}
    )
    expect(prompt).toHaveBeenCalledExactlyOnceWith({
      scope: sending,
      request: five,
      approval,
    })
    // The send failed after the code, and the code is still good: for this
    // payment, and for no other
    expect(store.has(sending, five)).toBe(true)
    expect(store.has(sending, six)).toBe(false)
  })

  it('takes the words from the one who knows them, when something else sends', async () => {
    const { ui, prompt } = fakeUi()
    const approval = { title: 'Release 25.00 ACUSD', facts: [] }
    const refused = challenge('ops:hold:release', { params: { holdId: 'h1' } })

    await withStepUp(() => approving(approval, Promise.reject(refused)), {
      scope: 'ops:hold:release',
      ui,
      store: createStepUpStore(),
    }).catch(() => {})
    expect(prompt).toHaveBeenCalledExactlyOnceWith({
      scope: 'ops:hold:release',
      request: { params: { holdId: 'h1' } },
      approval,
    })
  })

  it('forgets a single-use grant once the write went through', async () => {
    const store = createStepUpStore()
    const single = grant({ scope: sending, singleUse: true })
    const { ui } = fakeUi({ status: 'verified', grant: single })
    const send = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(challenge(sending, five))
      .mockResolvedValueOnce('sent')

    await withStepUp(send, { scope: sending, ui, store })
    expect(store.has(sending, five)).toBe(false)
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

  it('asks again for another payment, and not for the same one', async () => {
    const store = createStepUpStore()
    const { ui, prompt } = fakeUi({
      status: 'verified',
      grant: grant({ scope: sending, singleUse: true }),
    })
    const approval = { title: 'Send 5.00 ACUSD', facts: [] }
    await ensureStepUp(sending, { request: five, approval, ui, store })
    await ensureStepUp(sending, { request: payment('5.00'), ui, store })
    expect(prompt).toHaveBeenCalledExactlyOnceWith({
      scope: sending,
      request: five,
      approval,
    })
    await ensureStepUp(sending, { request: six, ui, store })
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('leaves the asking to the server when nobody says what the code is for', async () => {
    const { ui, prompt } = fakeUi()
    await ensureStepUp(sending, { ui, store: createStepUpStore() })
    expect(prompt).not.toHaveBeenCalled()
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
