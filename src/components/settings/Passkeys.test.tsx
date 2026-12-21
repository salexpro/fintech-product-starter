import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { MAX_PASSKEYS } from '~domain/passkeys/passkey'
import { registerStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'
import { stepUpStore } from '~lib/auth/step-up-store'

const make = vi.hoisted(() => vi.fn())
vi.mock('@simplewebauthn/browser', () => ({ startRegistration: make }))

import { Passkeys } from './Passkeys'

const passkey = (id: number, name = 'Passkey') => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  name,
  synced: true,
  createdAt: '2026-03-02T10:00:00.000Z',
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

let list = [passkey(1, 'Laptop')]
let needsCode = true
const fetchMock = vi.fn<typeof fetch>()
const writes = () =>
  fetchMock.mock.calls
    .map(([input]) => input as Request)
    .filter((request) => request.method !== 'GET')
    .map((request) => `${request.method} ${new URL(request.url).pathname}`)

const prompt = vi.fn(async ({ scope }): Promise<StepUpOutcome> => {
  needsCode = false
  return {
    status: 'verified',
    grant: { scope, expiresAt: new Date(Date.now() + 1000), singleUse: true },
  }
})
let unregister = () => {}

beforeEach(() => {
  list = [passkey(1, 'Laptop')]
  needsCode = true
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {})
  vi.stubGlobal('fetch', fetchMock)
  stepUpStore.clear()
  prompt.mockClear()
  unregister = registerStepUpUi({ prompt })
  make.mockReset().mockResolvedValue({ id: 'AAAA' })
  fetchMock.mockReset().mockImplementation(async (input) => {
    const request = input as Request
    const { pathname } = new URL(request.url)
    const guarded = /\/(options|remove)$/.exec(pathname)
    if (guarded && needsCode) {
      return json(
        {
          status: 403,
          code: 'STEP_UP_REQUIRED',
          scope: guarded[1] === 'remove' ? 'security:change' : 'passkey:add',
        },
        403
      )
    }
    if (pathname.endsWith('/options')) {
      return json({
        challengeId: 'challenge',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        options: { challenge: 'AAAA' },
      })
    }
    if (pathname.endsWith('/remove')) {
      const [removed] = list
      list = []
      return json({ passkey: removed })
    }
    if (request.method === 'POST') {
      list = [...list, passkey(2, 'Phone')]
      return json({ passkey: passkey(2, 'Phone') }, 201)
    }
    if (request.method === 'PATCH') {
      const { name } = (await request.clone().json()) as { name: string }
      list = [passkey(1, name)]
      return json({ passkey: list[0] })
    }
    return json({ passkeys: list })
  })
})

afterEach(() => {
  unregister()
  vi.unstubAllGlobals()
})

const show = (props: Partial<Parameters<typeof Passkeys>[0]> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LiveRegion>
        <Passkeys canAdd {...props} />
      </LiveRegion>
    </QueryClientProvider>
  )

const addButton = () => screen.findByRole('button', { name: /Add a passkey/ })

describe('Passkeys', () => {
  it('asks for a code, then the device, and lists the passkey only after the server has it', async () => {
    show()
    await screen.findByText('Laptop')
    await userEvent.click(await addButton())

    await screen.findByText('Phone')
    expect(prompt).toHaveBeenCalledExactlyOnceWith({ scope: 'passkey:add' })
    expect(writes()).toEqual([
      'POST /api/v1/me/passkeys/options',
      'POST /api/v1/me/passkeys/options',
      'POST /api/v1/me/passkeys',
    ])
    expect(
      screen.getAllByText(
        /^Your passkey was added\. You can sign in with it/
      )[0]
    ).toBeVisible()
  })

  it('needs no new code to try again after the prompt was closed', async () => {
    make.mockRejectedValueOnce(
      Object.assign(new Error('raw'), {
        code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
      })
    )
    show()
    await userEvent.click(await addButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The passkey prompt was closed. Nothing was added. You can try again now with no new code.'
    )
    // A second trip for a challenge would ask for a code
    needsCode = true
    await userEvent.click(await addButton())
    await screen.findByText('Phone')
    expect(prompt).toHaveBeenCalledOnce()
  })

  it('renames one in its row', async () => {
    show()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Rename Laptop' })
    )
    const field = screen.getByLabelText('Name')
    expect(field).toHaveFocus()
    await userEvent.clear(field)
    await userEvent.type(field, 'Work laptop{Enter}')
    expect(
      await screen.findByRole('button', { name: 'Rename Work laptop' })
    ).toBeVisible()
  })

  it('takes a name from the list where names are not typed', async () => {
    show({ nameChoices: ['My phone'] })
    await userEvent.click(
      await screen.findByRole('button', { name: 'Rename Laptop' })
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Name' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('confirms, asks for a code and says what is left to do after removing one', async () => {
    show()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove Laptop' })
    )
    const dialog = await screen.findByRole('dialog', { name: 'Remove Laptop?' })
    expect(writes()).toEqual([])
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Remove' })
    )
    await screen.findByText('No passkeys yet')
    expect(prompt).toHaveBeenCalledExactlyOnceWith({ scope: 'security:change' })
    expect(
      screen.getAllByText(
        /^Laptop was removed\. Delete it on your device too/
      )[0]
    ).toBeVisible()
  })

  it.each([
    [
      'without an authenticator app',
      { canAdd: false },
      /authenticator app first/,
    ],
    ['in a browser without passkeys', {}, /This browser has no passkeys/],
    ['with the most one can have', {}, /which is the most you can have/],
  ])('says why none can be added %s', async (name, props, reason) => {
    if (name.includes('browser'))
      vi.stubGlobal('PublicKeyCredential', undefined)
    if (name.includes('most')) {
      list = Array.from({ length: MAX_PASSKEYS }, (_, i) => passkey(i + 1))
    }
    show(props)
    await waitFor(() => expect(screen.getByText(reason)).toBeVisible())
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Add a passkey/ })).toBeNull()
    )
  })
})
