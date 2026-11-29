import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { ApiError } from '~lib/api/errors'

import { createStepUpStore } from './step-up-store'
import type { StepUpOutcome, StepUpUi } from './step-up-ui'
import { useStepUpForm } from './use-step-up-form'

const scope = 'ops:role:assign' as const
const schema = z.object({
  role: z.enum(['auditor', 'ops_admin'], { error: 'Choose a role' }),
})

const verified: StepUpOutcome = {
  status: 'verified',
  grant: {
    scope,
    singleUse: false,
    expiresAt: new Date(Date.now() + 600_000),
  },
}

function setup(
  options: {
    outcome?: StepUpOutcome
    submit?: (values: { role: string }) => Promise<string>
  } = {}
) {
  const events: string[] = []
  const prompt = vi.fn(async () => {
    events.push('prompt')
    return options.outcome ?? verified
  })
  const submit = vi.fn(async (values: { role: string }) => {
    events.push('submit')
    return options.submit ? options.submit(values) : `saved ${values.role}`
  })
  const onSuccess = vi.fn()
  const store = createStepUpStore()
  const ui: StepUpUi = { prompt }
  const hook = renderHook(() =>
    useStepUpForm({ schema, scope, submit, onSuccess, ui, store })
  )
  return { ...hook, events, prompt, submit, onSuccess, store }
}

describe('useStepUpForm', () => {
  it('validates first: a wrong form shows its errors and asks for nothing', async () => {
    const { result, prompt, submit } = setup()

    await act(async () => {
      expect(await result.current.submit({ role: 'root' })).toBeUndefined()
    })

    expect(result.current.fieldErrors).toEqual({ role: 'Choose a role' })
    expect(result.current.status).toBe('idle')
    expect(prompt).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })

  it('then asks for step-up, then submits', async () => {
    const { result, events, onSuccess } = setup()

    await act(async () => {
      expect(await result.current.submit({ role: 'auditor' })).toBe(
        'saved auditor'
      )
    })

    expect(events).toEqual(['prompt', 'submit'])
    expect(result.current.status).toBe('success')
    expect(result.current.fieldErrors).toEqual({})
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('saved auditor')
  })

  it('does not ask again while the tab knows of a live grant', async () => {
    const { result, events } = setup()
    await act(async () => {
      await result.current.submit({ role: 'auditor' })
    })
    await act(async () => {
      await result.current.submit({ role: 'ops_admin' })
    })
    expect(events).toEqual(['prompt', 'submit', 'submit'])
  })

  it('sends without asking first while the kill switch is on', async () => {
    const prompt = vi.fn(async () => verified)
    const submit = vi.fn(async () => 'saved')
    const { result } = renderHook(() =>
      useStepUpForm({
        schema,
        scope,
        submit,
        enforced: false,
        ui: { prompt },
        store: createStepUpStore(),
      })
    )

    await act(async () => {
      expect(await result.current.submit({ role: 'auditor' })).toBe('saved')
    })

    expect(prompt).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledOnce()
    expect(result.current.status).toBe('success')
  })

  it('sends nothing when the person closes the prompt', async () => {
    const { result, submit } = setup({ outcome: { status: 'cancelled' } })

    await act(async () => {
      expect(await result.current.submit({ role: 'auditor' })).toBeUndefined()
    })

    expect(submit).not.toHaveBeenCalled()
    expect(result.current.status).toBe('idle')
    // Closing a prompt is not an error to show
    expect(result.current.formError).toBeNull()
  })

  it('shows the status of each step, and success only after the server answers', async () => {
    let finishPrompt: (outcome: StepUpOutcome) => void = () => {}
    let finishSubmit: (value: string) => void = () => {}
    const prompt = vi.fn(
      () => new Promise<StepUpOutcome>((resolve) => (finishPrompt = resolve))
    )
    const submit = vi.fn(
      () => new Promise<string>((resolve) => (finishSubmit = resolve))
    )
    const { result } = renderHook(() =>
      useStepUpForm({
        schema,
        scope,
        submit,
        ui: { prompt },
        store: createStepUpStore(),
      })
    )

    let pending: Promise<unknown> = Promise.resolve()
    act(() => {
      pending = result.current.submit({ role: 'auditor' })
    })
    await waitFor(() => expect(result.current.status).toBe('verifying'))

    await act(async () => finishPrompt(verified))
    await waitFor(() => expect(result.current.status).toBe('submitting'))
    expect(result.current.status).not.toBe('success')

    await act(async () => {
      finishSubmit('saved')
      await pending
    })
    expect(result.current.status).toBe('success')
  })

  it('ignores a second submit while the first is running', async () => {
    let finish: (value: string) => void = () => {}
    const submit = vi.fn(
      () => new Promise<string>((resolve) => (finish = resolve))
    )
    const store = createStepUpStore()
    store.remember(verified.status === 'verified' ? verified.grant : never())
    const { result } = renderHook(() =>
      useStepUpForm({ schema, scope, submit, ui: { prompt: vi.fn() }, store })
    )

    let first: Promise<unknown> = Promise.resolve()
    let second: Promise<unknown> = Promise.resolve()
    act(() => {
      first = result.current.submit({ role: 'auditor' })
      second = result.current.submit({ role: 'auditor' })
    })
    await waitFor(() => expect(submit).toHaveBeenCalled())
    await act(async () => {
      finish('saved')
      await Promise.all([first, second])
    })

    expect(submit).toHaveBeenCalledOnce()
    expect(await second).toBeUndefined()
  })

  it('puts field errors from the server next to the fields', async () => {
    const { result } = setup({
      submit: async () => {
        throw new ApiError(422, {
          type: 'about:blank',
          title: 'Unprocessable Content',
          status: 422,
          code: 'VALIDATION_FAILED',
          errors: [{ path: 'role', message: 'This role is not available' }],
        })
      },
    })

    await act(async () => {
      await result.current.submit({ role: 'auditor' })
    })

    expect(result.current.fieldErrors).toEqual({
      role: 'This role is not available',
    })
    expect(result.current.formError).toBeNull()
    expect(result.current.status).toBe('idle')
  })

  it('shows any other failure as an error of the whole form', async () => {
    const { result, onSuccess } = setup({
      submit: async () => {
        throw new ApiError(409, {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'ROLE_CHANGE_OWN_ADMIN',
          detail: 'You cannot remove your own admin role.',
        })
      },
    })

    await act(async () => {
      await result.current.submit({ role: 'auditor' })
    })

    expect(result.current.formError).toBe(
      'You cannot remove your own admin role.'
    )
    expect(result.current.status).toBe('idle')
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('prompts again and retries when the server says the grant is gone', async () => {
    let calls = 0
    const { result, events, store } = setup({
      submit: async () => {
        calls += 1
        if (calls === 1) {
          throw new ApiError(403, {
            type: 'about:blank',
            title: 'Forbidden',
            status: 403,
            code: 'STEP_UP_REQUIRED',
            scope,
          })
        }
        return 'saved'
      },
    })
    // The tab believes it has a grant. The server knows better.
    store.remember(verified.status === 'verified' ? verified.grant : never())

    await act(async () => {
      expect(await result.current.submit({ role: 'auditor' })).toBe('saved')
    })
    expect(events).toEqual(['submit', 'prompt', 'submit'])
  })

  it('clears everything on reset', async () => {
    const { result } = setup()
    await act(async () => {
      await result.current.submit({ role: 'root' })
    })
    act(() => result.current.reset())
    expect(result.current.fieldErrors).toEqual({})
    expect(result.current.status).toBe('idle')
  })
})

function never(): never {
  throw new Error('unreachable')
}
