import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  configure,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { Dialog, DialogContent, DialogTitle, LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import type { GateAnswer } from '~domain/ops/gate'
import { meQueryKey } from '~components/auth/use-me'
import { STALE_COPY_MESSAGE } from '~lib/api/conflict'
import type { StepUpScope } from '~domain/step-up/policy'
import { ApiError } from '~lib/api/errors'
import type { Me } from '~lib/api/types'
import type { OperationId } from '~lib/api/operations.gen'
import { stepUpStore } from '~lib/auth/step-up-store'
import {
  registerStepUpUi,
  type StepUpOutcome,
  type StepUpUi,
} from '~lib/auth/step-up-ui'

import { opsAction, OpsActions, type OpsActionsProps } from './OpsAction'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

// What the live region says, out of sight, is read from the region
configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

/** A made-up record: a transfer parked for a person. */
interface Parked {
  id: string
  version: number
  state: 'parked' | 'failed' | 'settled'
}

const RECORD: Parked = { id: 'tr_1', version: 3, state: 'parked' }
const allowed: GateAnswer = { allowed: true }
const NOT_PARKED: GateAnswer = {
  allowed: false,
  reason: 'TRANSFER_NOT_PARKED',
  message: 'Only a parked transfer can be resolved.',
}

const me = (roles: Role[], stepUpEnforced = false): Me => ({
  user: {
    id: 'user_morgan',
    name: 'Morgan Diaz',
    email: 'morgan.diaz@example.org',
    twoFactorEnabled: true,
  },
  roles,
  permissions: permissionsFor(roles),
  credentialKind: 'session',
  sessionExpiresAt: '2030-01-01T00:00:00.000Z',
  stepUpEnforced,
})

const problem = (status: number, code: string, detail: string) =>
  new ApiError(status, {
    type: 'about:blank',
    title: 'Conflict',
    status,
    code,
    detail,
  })

const OUTCOMES = [
  { value: 'PROVIDER_FAILED', label: 'The bank says it failed' },
  { value: 'PROVIDER_RETURNED', label: 'The bank sent it back' },
] as const

interface Setup {
  gates?: { retry?: GateAnswer; fail?: GateAnswer }
  retry?: (body: unknown, headers: unknown) => Promise<Parked>
  fail?: (body: unknown, headers: unknown) => Promise<Parked>
  refetch?: () => Promise<unknown>
  viewer?: Me
  props?: Partial<OpsActionsProps>
}

/**
 * A screen with two actions on one record: Retry, which sends at once
 * on a route without step-up, and Fail, which asks first, with a note.
 * The record moves to what the server answers.
 */
function setup({
  gates = {},
  // The server moves the version on, as every update does
  retry = vi.fn(async (body: unknown) => ({
    ...RECORD,
    version: (body as { expectedVersion: number }).expectedVersion + 1,
  })),
  fail = vi.fn(async (body: unknown) => ({
    ...RECORD,
    version: (body as { expectedVersion: number }).expectedVersion + 1,
    state: 'failed' as const,
  })),
  refetch = vi.fn(async () => undefined),
  viewer = me(['ops_admin']),
  props = {},
}: Setup = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)

  // Moves the record on, as a refetch behind the screen does
  let reload: (next: Parked) => void = () => {}

  function Screen() {
    const [record, setRecord] = useState(RECORD)
    reload = setRecord
    const closed = record.state !== 'parked' ? NOT_PARKED : undefined
    return (
      <>
        <h1 id="heading" tabIndex={-1}>
          Transfer
        </h1>
        <OpsActions
          record={record}
          refetch={refetch}
          focusOnClose="heading"
          permission="ops:transfers:resolve"
          {...props}
          actions={[
            opsAction({
              id: 'retry',
              label: 'Retry',
              gate: closed ?? gates.retry ?? allowed,
              operationId: 'rejectHold',
              send: (body, headers) => retry(body, headers),
              onDone: (next) => setRecord(next),
              success: 'Sent to the bank again.',
            }),
            opsAction({
              id: 'fail',
              label: 'Fail',
              gate: closed ?? gates.fail ?? allowed,
              operationId: 'rejectHold',
              variant: 'outline',
              confirm: {
                title: 'Fail this transfer?',
                description: 'The money goes back to the customer.',
                tone: 'danger',
                note: {
                  label: 'What the bank said',
                  placeholder: 'Choose one',
                  options: OUTCOMES,
                  missing: 'Choose what the bank said.',
                },
              },
              send: (body, headers) => fail(body, headers),
              onDone: (next) => setRecord(next),
              success: 'Failed. The money goes back to the customer.',
            }),
          ]}
        />
      </>
    )
  }

  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <Screen />
      </LiveRegion>
    </QueryClientProvider>
  )
  return {
    client,
    retry,
    fail,
    refetch,
    reload: (next: Parked) => act(() => reload(next)),
  }
}

const retryButton = () => screen.getByRole('button', { name: 'Retry' })
const failButton = () => screen.getByRole('button', { name: 'Fail' })
const liveRegion = () =>
  document.querySelector<HTMLElement>('[data-slot="live-region"]')!

async function failWith(label: string | null) {
  await userEvent.click(failButton())
  const dialog = await screen.findByRole('dialog')
  if (label) {
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: /What the bank said/ })
    )
    await userEvent.click(await screen.findByRole('option', { name: label }))
  }
  await userEvent.click(within(dialog).getByRole('button', { name: 'Fail' }))
  return dialog
}

describe('OpsAction: what else the console keeps', () => {
  const LIST = ['the list of transfers']
  const isOld = (client: QueryClient) =>
    client.getQueryState(LIST)?.isInvalidated

  it('is old once an action went through, whichever record it was about', async () => {
    const { client } = setup()
    client.setQueryData(LIST, ['tr_1'])
    await userEvent.click(retryButton())
    expect(await screen.findByText('Sent to the bank again.')).toBeVisible()
    expect(isOld(client)).toBe(true)
  })

  it('stays as it is when nothing was done', async () => {
    const { client } = setup({
      retry: vi.fn(async () => {
        throw problem(500, 'INTERNAL', 'Something went wrong.')
      }),
    })
    client.setQueryData(LIST, ['tr_1'])
    await userEvent.click(retryButton())
    expect(await screen.findByText(/went wrong/)).toBeVisible()
    expect(isOld(client)).toBe(false)
  })
})

describe('OpsAction: an action the gate does not allow', () => {
  it('is disabled, with the reason as text next to it', () => {
    setup({ gates: { retry: NOT_PARKED } })
    expect(retryButton()).toBeDisabled()
    expect(retryButton()).toHaveAccessibleDescription(
      'Only a parked transfer can be resolved.'
    )
    expect(
      screen.getByText('Only a parked transfer can be resolved.')
    ).toBeVisible()
    expect(failButton()).toBeEnabled()
  })

  it('says a reason once when two actions share it', () => {
    setup({ gates: { retry: NOT_PARKED, fail: NOT_PARKED } })
    expect(
      screen.getAllByText('Only a parked transfer can be resolved.')
    ).toHaveLength(1)
    expect(failButton()).toHaveAccessibleDescription(
      'Only a parked transfer can be resolved.'
    )
  })

  it('cannot be used without naming the permission the actions need', () => {
    const props = {
      record: RECORD,
      refetch: async () => undefined,
      actions: [],
    }
    // @ts-expect-error A read-only role would otherwise see the buttons
    const missing: OpsActionsProps = props
    expect(missing).toBe(props)
  })

  it('shows a person without the permission the reason, and no buttons', () => {
    const NOT_PERMITTED: GateAnswer = {
      allowed: false,
      reason: 'TRANSFER_RESOLVE_NOT_PERMITTED',
      message: 'Your role can look at transfers but cannot resolve them.',
    }
    setup({
      viewer: me(['ops_reviewer']),
      gates: { retry: NOT_PERMITTED, fail: NOT_PERMITTED },
      props: { permission: 'ops:transfers:resolve' },
    })
    expect(screen.queryByRole('button')).toBeNull()
    expect(
      screen.getByText(
        'Your role can look at transfers but cannot resolve them.'
      )
    ).toBeVisible()
  })
})

describe('OpsAction: the write', () => {
  it('sends the version looked at, under an idempotency key', async () => {
    const { retry } = setup()
    await userEvent.click(retryButton())

    expect(retry).toHaveBeenCalledOnce()
    const [body, headers] = vi.mocked(retry).mock.calls[0]
    expect(body).toEqual({ expectedVersion: 3 })
    expect((headers as Record<string, string>)['Idempotency-Key']).toMatch(
      /^[0-9a-f-]{36}$/
    )
  })

  it('shows success only once the server has answered', async () => {
    let answer: (record: Parked) => void = () => {}
    const retry = vi.fn(
      () => new Promise<Parked>((resolve) => (answer = resolve))
    )
    setup({ retry })

    await userEvent.click(retryButton())
    expect(screen.queryByText('Sent to the bank again.')).toBeNull()
    expect(retryButton()).toHaveAttribute('aria-busy', 'true')

    answer({ ...RECORD, version: 4 })

    expect(await screen.findByText('Sent to the bank again.')).toBeVisible()
    expect(liveRegion()).toHaveTextContent('Sent to the bank again.')
  })

  it('repeats the same request, under the same key, after a failure', async () => {
    const retry = vi
      .fn()
      .mockRejectedValueOnce(
        problem(503, 'SERVICE_UNAVAILABLE', 'The service is down. Try again.')
      )
      .mockResolvedValueOnce({ ...RECORD, version: 4 })
    setup({ retry })

    await userEvent.click(retryButton())
    expect(
      await screen.findByText('The service is down. Try again.')
    ).toBeVisible()
    await userEvent.click(retryButton())

    expect(await screen.findByText('Sent to the bank again.')).toBeVisible()
    const keys = retry.mock.calls.map(
      ([, headers]) => (headers as Record<string, string>)['Idempotency-Key']
    )
    expect(keys[0]).toBe(keys[1])
  })

  it('moves focus to the heading when the answer closes the action', async () => {
    setup()
    await userEvent.click(retryButton())
    // Still parked: Retry stays open, and keeps focus
    await screen.findByText('Sent to the bank again.')
    expect(retryButton()).toHaveFocus()

    await failWith('The bank sent it back')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Transfer' })).toHaveFocus()
    )
  })
})

describe('OpsAction: the note', () => {
  it('asks for a note before anything is sent', async () => {
    const { fail } = setup()
    const dialog = await failWith(null)

    expect(
      await within(dialog).findByText('Choose what the bank said.')
    ).toBeVisible()
    expect(fail).not.toHaveBeenCalled()
  })

  it('takes the message away once a note is chosen, and says nothing went wrong', async () => {
    const { fail } = setup()
    const dialog = await failWith(null)
    await within(dialog).findByText('Choose what the bank said.')

    await userEvent.click(
      within(dialog).getByRole('combobox', { name: /What the bank said/ })
    )
    await userEvent.click(
      await screen.findByRole('option', { name: 'The bank sent it back' })
    )

    // Nothing was sent, so nothing "did not go through"
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(
      within(dialog).queryByText('That did not go through. Try again.')
    ).toBeNull()
    expect(fail).not.toHaveBeenCalled()
  })

  it('says a press did not go through when it fails with no message of its own, after one was taken away', async () => {
    // A stale copy whose reload fails too: the press ends with nothing
    // to say for itself
    const fail = vi.fn(async () => {
      throw problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
    })
    const refetch = vi.fn(async () => {
      throw new Error('The reload failed')
    })
    setup({ fail, refetch })
    const dialog = await failWith(null)
    await within(dialog).findByText('Choose what the bank said.')
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: /What the bank said/ })
    )
    await userEvent.click(
      await screen.findByRole('option', { name: 'The bank sent it back' })
    )

    await userEvent.click(within(dialog).getByRole('button', { name: 'Fail' }))

    // Not kept quiet because the last message was taken away
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'That did not go through. Try again.'
    )
    expect(fail).toHaveBeenCalledTimes(1)
  })

  it('sends the note chosen from the list, with the version', async () => {
    const { fail } = setup()
    await failWith('The bank sent it back')

    expect(
      await screen.findByText('Failed. The money goes back to the customer.')
    ).toBeVisible()
    expect(vi.mocked(fail).mock.calls[0][0]).toEqual({
      expectedVersion: 3,
      note: 'PROVIDER_RETURNED',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the dialog open with the error when the write fails', async () => {
    const fail = vi.fn(async () => {
      throw problem(500, 'INTERNAL_ERROR', 'Something went wrong on our side.')
    })
    setup({ fail })
    const dialog = await failWith('The bank says it failed')

    expect(
      await within(dialog).findByText('Something went wrong on our side.')
    ).toBeVisible()
    expect(screen.getByRole('dialog')).toBeVisible()
  })

  it('sends one write for two clicks on the dialog in one frame', async () => {
    const { fail } = setup()
    await userEvent.click(failButton())
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: /What the bank said/ })
    )
    await userEvent.click(
      await screen.findByRole('option', { name: 'The bank sent it back' })
    )

    const confirm = within(dialog).getByRole('button', { name: 'Fail' })
    confirm.click()
    confirm.click()

    await screen.findByText('Failed. The money goes back to the customer.')
    expect(fail).toHaveBeenCalledOnce()
  })
})

describe('OpsAction: a stale copy', () => {
  it('loads the record again first, then says it changed while they were looking', async () => {
    const order: string[] = []
    const retry = vi.fn(async () => {
      order.push('send')
      throw problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
    })
    const refetch = vi.fn(async () => {
      order.push('refetch')
    })
    setup({ retry, refetch })

    await userEvent.click(retryButton())

    expect(await screen.findByText(STALE_COPY_MESSAGE)).toBeVisible()
    expect(liveRegion()).toHaveTextContent(STALE_COPY_MESSAGE)
    // Loaded again before the person is told, and never sent again
    expect(order).toEqual(['send', 'refetch'])
    expect(retryButton()).toBeEnabled()
  })

  it('says what the screen chooses to say about the fresh copy', async () => {
    setup({
      retry: async () => {
        throw problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      },
      props: {
        staleMessage: () =>
          'This transfer was resolved while you were looking at it.',
      },
    })
    await userEvent.click(retryButton())
    expect(
      await screen.findByText(
        'This transfer was resolved while you were looking at it.'
      )
    ).toBeVisible()
  })

  it('closes the dialog and keeps the page, for an action that asked first', async () => {
    const fail = vi.fn(async () => {
      throw problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
    })
    const { refetch } = setup({ fail })

    await failWith('The bank sent it back')

    expect(await screen.findByText(STALE_COPY_MESSAGE)).toBeVisible()
    expect(refetch).toHaveBeenCalledOnce()
    expect(fail).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('OpsAction: a copy that moves on behind the dialog', () => {
  it('sends the version the dialog was opened on, so the server can say it is stale', async () => {
    // The server is at version 4 once the screen has loaded it again
    const fail = vi.fn(async (body: unknown) => {
      const { expectedVersion } = body as { expectedVersion: number }
      if (expectedVersion !== 4) {
        throw problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      }
      return { ...RECORD, version: 5, state: 'failed' as const }
    })
    const { reload } = setup({ fail })

    await userEvent.click(failButton())
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: /What the bank said/ })
    )
    await userEvent.click(
      await screen.findByRole('option', { name: 'The bank sent it back' })
    )
    // A refetch on window focus brings version 4 while the dialog is open
    reload({ ...RECORD, version: 4 })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Fail' }))

    expect(await screen.findByText(STALE_COPY_MESSAGE)).toBeVisible()
    expect(vi.mocked(fail).mock.calls[0][0]).toEqual({
      expectedVersion: 3,
      note: 'PROVIDER_RETURNED',
    })
    expect(fail).toHaveBeenCalledOnce()
  })
})

describe('OpsAction: a business refusal', () => {
  it('shows the message of the code, brings the screen up to date, and sends nothing again', async () => {
    const detail = 'This transfer is no longer parked. It was resolved already.'
    const retry = vi.fn(async () => {
      throw problem(409, 'TRANSFER_NOT_PARKED', detail)
    })
    const { refetch } = setup({ retry })

    await userEvent.click(retryButton())

    expect(await screen.findByText(detail)).toBeVisible()
    expect(liveRegion()).toHaveTextContent(detail)
    expect(refetch).toHaveBeenCalledOnce()
    expect(retry).toHaveBeenCalledOnce()
  })

  it('does not take the 409s of an idempotency key for one', async () => {
    const retry = vi.fn(async () => {
      throw problem(
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        'The first request with this key is still running.'
      )
    })
    const { refetch } = setup({ retry })

    await userEvent.click(retryButton())

    expect(
      await screen.findByText(
        'The first request with this key is still running.'
      )
    ).toBeVisible()
    expect(refetch).not.toHaveBeenCalled()
  })
})

describe('OpsAction: step-up', () => {
  it('is a step-up button when the route asks for a code', () => {
    const client = new QueryClient()
    client.setQueryData(meQueryKey, me(['ops_admin'], true))
    render(
      <QueryClientProvider client={client}>
        <OpsActions
          record={RECORD}
          refetch={async () => undefined}
          permission="ops:holds:decide"
          actions={[
            opsAction({
              id: 'release',
              label: 'Release',
              gate: allowed,
              operationId: 'releaseHold',
              send: async () => RECORD,
              success: 'Released.',
            }),
            opsAction({
              id: 'reject',
              label: 'Reject',
              gate: allowed,
              operationId: 'rejectHold',
              send: async () => RECORD,
              success: 'Rejected.',
            }),
          ]}
        />
      </QueryClientProvider>
    )
    expect(
      screen.getByRole('button', { name: 'Release' })
    ).toHaveAccessibleDescription('Asks you to verify it is you first')
    expect(screen.getByRole('button', { name: 'Release' })).toHaveAttribute(
      'data-step-up',
      'required'
    )
    expect(screen.getByRole('button', { name: 'Reject' })).not.toHaveAttribute(
      'data-step-up'
    )
  })
})

/**
 * How the server refuses a write whose code is good for one request: it says
 * which one, and the client keeps what was sent, so the code covers just that.
 */
function wantsCode(): ApiError {
  const error = new ApiError(403, {
    type: 'about:blank',
    title: 'Forbidden',
    status: 403,
    code: 'STEP_UP_REQUIRED',
    scope: 'ops:hold:release',
  } as ConstructorParameters<typeof ApiError>[1])
  error.refusedRequest = { params: { holdId: RECORD.id } }
  return error
}

describe('OpsAction: step-up enforced', () => {
  const unregister: (() => void)[] = []
  afterEach(() => {
    for (const off of unregister.splice(0)) off()
    stepUpStore.clear()
  })

  /** A prompt the test answers, standing in for the code dialog. */
  function prompt(scope: StepUpScope = 'ops:hold:release') {
    let answer: (outcome: StepUpOutcome) => void = () => {}
    const ui: StepUpUi = {
      prompt: vi.fn(
        () => new Promise<StepUpOutcome>((resolve) => (answer = resolve))
      ),
    }
    unregister.push(registerStepUpUi(ui))
    return {
      ui,
      verify: () =>
        act(() =>
          answer({
            status: 'verified',
            grant: {
              scope,
              expiresAt: new Date(Date.now() + 600_000),
              singleUse: false,
            },
          })
        ),
      cancel: () => act(() => answer({ status: 'cancelled' })),
    }
  }

  function renderRelease(
    confirm = false,
    operationId: OperationId = 'releaseHold'
  ) {
    // The server refuses the first try, and takes the one after the code
    const send = vi
      .fn(async () => ({ ...RECORD, version: 4 }))
      .mockRejectedValueOnce(wantsCode())
    const client = new QueryClient()
    client.setQueryData(meQueryKey, me(['ops_admin'], true))
    render(
      <QueryClientProvider client={client}>
        <OpsActions
          record={RECORD}
          refetch={async () => undefined}
          permission="ops:holds:decide"
          actions={[
            opsAction({
              id: 'release',
              label: 'Release',
              gate: allowed,
              // A route behind ops:hold:release, unless a test says so
              operationId,
              ...(confirm ? { confirm: { title: 'Release this hold?' } } : {}),
              send,
              success: 'Released.',
            }),
          ]}
        />
      </QueryClientProvider>
    )
    return {
      send,
      button: () => screen.getByRole('button', { name: 'Release' }),
    }
  }

  it('asks for a code for the request the server refused, and sends that again', async () => {
    const { ui, verify } = prompt()
    const { send, button } = renderRelease()

    await userEvent.click(button())

    await waitFor(() =>
      expect(ui.prompt).toHaveBeenCalledWith({
        scope: 'ops:hold:release',
        request: { params: { holdId: RECORD.id } },
        approval: undefined,
      })
    )
    expect(send).toHaveBeenCalledOnce()
    expect(screen.queryByText('Released.')).toBeNull()
    expect(button()).toHaveAttribute('aria-busy', 'true')

    await verify()

    expect(await screen.findByText('Released.')).toBeVisible()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('asks first, and sends only then, where a code covers a while', async () => {
    const { ui, verify } = prompt('ops:outbox:switch')
    const { send, button } = renderRelease(false, 'setOutboxSwitch')
    send.mockReset()
    send.mockResolvedValue({ ...RECORD, version: 4 })

    await userEvent.click(button())
    expect(ui.prompt).toHaveBeenCalledWith({
      scope: 'ops:outbox:switch',
      request: undefined,
      approval: undefined,
    })
    expect(send).not.toHaveBeenCalled()

    await verify()
    expect(await screen.findByText('Released.')).toBeVisible()
    expect(send).toHaveBeenCalledOnce()
  })

  it('does nothing when the prompt is closed, and says nothing went wrong', async () => {
    const { ui, cancel } = prompt()
    const { send, button } = renderRelease()

    await userEvent.click(button())
    await waitFor(() => expect(ui.prompt).toHaveBeenCalled())
    await cancel()

    await waitFor(() => expect(button()).not.toHaveAttribute('aria-busy'))
    // Refused for want of a code, and not sent again
    expect(send).toHaveBeenCalledOnce()
    expect(screen.queryByText('Released.')).toBeNull()
    expect(document.querySelector('.text-danger-100')).toBeNull()
    expect(button()).toBeEnabled()
  })

  it('does not ask again within a grant this tab knows of', async () => {
    const { ui } = prompt()
    stepUpStore.remember({
      scope: 'ops:outbox:switch',
      expiresAt: new Date(Date.now() + 600_000),
      singleUse: false,
    })
    const { send, button } = renderRelease(false, 'setOutboxSwitch')
    send.mockReset()
    send.mockResolvedValue({ ...RECORD, version: 4 })

    await userEvent.click(button())

    expect(await screen.findByText('Released.')).toBeVisible()
    expect(ui.prompt).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledOnce()
  })

  it('moves focus to the heading after a confirm, then a code, close the action', async () => {
    const { verify } = prompt()
    const client = new QueryClient()
    client.setQueryData(meQueryKey, me(['ops_admin'], true))

    function Screen() {
      const [record, setRecord] = useState(RECORD)
      return (
        <>
          <h1 id="heading" tabIndex={-1}>
            Transfer
          </h1>
          <OpsActions
            record={record}
            refetch={async () => undefined}
            focusOnClose="heading"
            permission="ops:holds:decide"
            actions={[
              opsAction({
                id: 'release',
                label: 'Release',
                gate: record.state === 'parked' ? allowed : NOT_PARKED,
                operationId: 'releaseHold',
                confirm: { title: 'Release this hold?' },
                send: async (body) => ({
                  ...RECORD,
                  version: body.expectedVersion + 1,
                  state: 'settled' as const,
                }),
                onDone: (next) => setRecord(next),
                success: 'Released.',
              }),
            ]}
          />
        </>
      )
    }
    render(
      <QueryClientProvider client={client}>
        <Screen />
      </QueryClientProvider>
    )

    await userEvent.click(screen.getByRole('button', { name: 'Release' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Release' })
    )
    // The code is asked for once the person has confirmed
    await verify()

    expect(await screen.findByText('Released.')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Transfer' })).toHaveFocus()
    )
    expect(screen.getByRole('button', { name: 'Release' })).toBeDisabled()
  })

  it('keeps focus on the heading when both dialogs end their exit animations after the answer', async () => {
    // As in a browser: a dialog that closes stays on screen until its
    // exit animation ends, and then gives focus back to what had it
    // when it opened. The code dialog opened from the confirm dialog's
    // button, so it gives focus back there, into a dialog that is
    // closing too.
    const leave = document.createElement('style')
    leave.textContent =
      '[role="dialog"][data-state="closed"] { animation-name: leave; animation-duration: 200ms; }'
    document.head.append(leave)
    const endAnimation = (dialog: Element) =>
      act(async () => {
        const event = new Event('animationend', { bubbles: true })
        Object.defineProperty(event, 'animationName', { value: 'leave' })
        dialog.dispatchEvent(event)
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    const dialogTitled = (title: string) =>
      [...document.querySelectorAll('[role="dialog"]')].find((dialog) =>
        dialog.textContent?.includes(title)
      )

    // The code prompt as the app shows it: a dialog of the kit
    let answer: (outcome: StepUpOutcome) => void = () => {}
    function CodePrompt() {
      const [open, setOpen] = useState(false)
      useEffect(
        () =>
          registerStepUpUi({
            prompt: () =>
              new Promise<StepUpOutcome>((resolve) => {
                setOpen(true)
                answer = (outcome) => {
                  setOpen(false)
                  resolve(outcome)
                }
              }),
          }),
        []
      )
      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogTitle>Verify it is you</DialogTitle>
            <input aria-label="Authenticator code" />
          </DialogContent>
        </Dialog>
      )
    }

    const client = new QueryClient()
    client.setQueryData(meQueryKey, me(['ops_admin'], true))
    // Refused for want of a code the first time, as the server does
    let sent = 0

    function Screen() {
      const [record, setRecord] = useState(RECORD)
      return (
        <>
          <h1 id="heading" tabIndex={-1}>
            Transfer
          </h1>
          <OpsActions
            record={record}
            refetch={async () => undefined}
            focusOnClose="heading"
            permission="ops:holds:decide"
            actions={[
              opsAction({
                id: 'release',
                label: 'Release',
                gate: record.state === 'parked' ? allowed : NOT_PARKED,
                operationId: 'releaseHold',
                confirm: { title: 'Release this hold?' },
                send: async (body) => {
                  sent += 1
                  if (sent === 1) throw wantsCode()
                  return {
                    ...RECORD,
                    version: body.expectedVersion + 1,
                    state: 'settled' as const,
                  }
                },
                onDone: (next) => setRecord(next),
                success: 'Released.',
              }),
            ]}
          />
          <CodePrompt />
        </>
      )
    }

    try {
      render(
        <QueryClientProvider client={client}>
          <Screen />
        </QueryClientProvider>
      )

      await userEvent.click(screen.getByRole('button', { name: 'Release' }))
      const confirm = await screen.findByRole('dialog')
      await userEvent.click(
        within(confirm).getByRole('button', { name: 'Release' })
      )
      await waitFor(() =>
        expect(dialogTitled('Verify it is you')).toBeDefined()
      )
      const code = dialogTitled('Verify it is you')!

      // The code is right: the code dialog closes, the server answers
      // at once, and the confirm dialog closes. Both are still leaving.
      await act(async () =>
        answer({
          status: 'verified',
          grant: {
            scope: 'ops:hold:release',
            expiresAt: new Date(Date.now() + 600_000),
            singleUse: false,
          },
        })
      )
      expect(await screen.findByText('Released.')).toBeVisible()
      await waitFor(() =>
        expect(dialogTitled('Release this hold?')).toHaveAttribute(
          'data-state',
          'closed'
        )
      )

      // The code dialog closed first, so its animation ends first
      await endAnimation(code)
      await endAnimation(dialogTitled('Release this hold?')!)

      await waitFor(() =>
        expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)
      )
      await waitFor(() =>
        expect(screen.getByRole('heading', { name: 'Transfer' })).toHaveFocus()
      )
    } finally {
      leave.remove()
    }
  })

  it('keeps the dialog open, with nothing done, when the prompt is closed after a confirm', async () => {
    const { ui, cancel } = prompt()
    const { send, button } = renderRelease(true)

    await userEvent.click(button())
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Release' })
    )
    await waitFor(() => expect(ui.prompt).toHaveBeenCalled())
    await cancel()

    expect(
      await within(dialog).findByText(
        'Nothing was done. Verify it is you to continue.'
      )
    ).toBeVisible()
    expect(send).toHaveBeenCalledOnce()
    expect(screen.queryByText('Released.')).toBeNull()
  })
})

describe('OpsAction: an answer that holds a secret', () => {
  it('leaves no copy of it in the mutation cache once it is handled', async () => {
    const client = new QueryClient()
    client.setQueryData(meQueryKey, me(['ops_admin']))
    const shown = vi.fn()
    render(
      <QueryClientProvider client={client}>
        <OpsActions
          record={RECORD}
          refetch={async () => undefined}
          permission="ops:integrations:manage"
          actions={[
            opsAction({
              id: 'rotate',
              label: 'Rotate secret',
              gate: allowed,
              operationId: 'rotateWebhookSecret',
              answerHoldsSecret: true,
              send: async () => ({ secret: 'whsec_shown_once' }),
              onDone: (result) => shown(result.secret),
              success: 'Rotated.',
            }),
            opsAction({
              id: 'pause',
              label: 'Pause',
              gate: allowed,
              operationId: 'setWebhookEndpointStatus',
              send: async () => ({ status: 'paused' }),
              onDone: () => {},
              success: 'Paused.',
            }),
          ]}
        />
      </QueryClientProvider>
    )
    const answers = () =>
      client
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.data)

    await userEvent.click(screen.getByRole('button', { name: 'Rotate secret' }))
    expect(await screen.findByText('Rotated.')).toBeVisible()
    expect(shown).toHaveBeenCalledWith('whsec_shown_once')
    await waitFor(() =>
      expect(answers()).not.toContainEqual({ secret: 'whsec_shown_once' })
    )

    // An answer with no secret stays, as React Query keeps any other
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(await screen.findByText('Paused.')).toBeVisible()
    expect(answers()).toContainEqual({ status: 'paused' })
  })
})
