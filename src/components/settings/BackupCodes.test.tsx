import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'
import { stepUpStore } from '~lib/auth/step-up-store'
import { registerStepUpUi } from '~lib/auth/step-up-ui'

const server = vi.hoisted(() => ({
  codes: null as { left: number; madeAt: string } | null,
  post: vi.fn(),
}))
vi.mock('~lib/api/client', () => ({
  api: { POST: server.post },
  $api: {
    queryOptions: (method: string, path: string) => ({
      queryKey: [method, path],
      queryFn: async () => ({ backupCodes: server.codes }),
    }),
  },
}))

import { BackupCodes } from './BackupCodes'

const CODES = Array.from({ length: 10 }, (_, index) => `AAAA${index}-BBBBB`)
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BackupCodes />
    </QueryClientProvider>
  )

beforeEach(() => {
  server.post.mockReset()
  server.codes = { left: 8, madeAt: '2026-12-24T10:00:00.000Z' }
  stepUpStore.clear()
})

describe('the backup codes of a person', () => {
  it.each([
    [null, 'You have no backup codes yet.', 'Make backup codes'],
    [8, '8 of 10 left.', 'Make new codes'],
    [2, '2 of 10 left. Make new ones before you run out.', 'Make new codes'],
    [0, 'You have used them all.', 'Make new codes'],
  ])('with %s left', async (left, words, button) => {
    server.codes =
      left === null ? null : { left, madeAt: '2026-12-24T10:00:00.000Z' }
    show()
    expect(await screen.findByText(words)).toBeVisible()
    expect(
      screen.getByRole('button', { name: new RegExp(button) })
    ).toBeVisible()
  })

  it('are made for a code, and shown until they are saved', async () => {
    const prompt = vi.fn(async () => ({
      status: 'verified' as const,
      grant: {
        scope: 'backup_codes:renew' as const,
        expiresAt: new Date(Date.now() + 60_000),
        singleUse: true,
      },
    }))
    const unregister = registerStepUpUi({ prompt })
    server.post
      .mockRejectedValueOnce(
        new ApiError(403, {
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          code: 'STEP_UP_REQUIRED',
          scope: 'backup_codes:renew',
        })
      )
      .mockResolvedValueOnce({ data: { backupCodes: CODES } })
    show()
    await userEvent.click(
      await screen.findByRole('button', { name: /Make new codes/ })
    )
    const list = await screen.findByRole('list', { name: 'Backup codes' })
    expect(prompt).toHaveBeenCalledOnce()
    expect(
      within(list)
        .getAllByRole('listitem')
        .map(({ textContent }) => textContent)
    ).toEqual(CODES)
    expect(
      screen.getByRole('heading', { name: 'Save your backup codes' })
    ).toHaveFocus()
    await userEvent.click(
      screen.getByRole('button', { name: 'I have saved them' })
    )
    expect(screen.queryByText(CODES[0])).toBeNull()
    unregister()
  })

  it('are asked for again when the answer was lost', async () => {
    server.post.mockResolvedValue({ data: { backupCodes: null } })
    show()
    await userEvent.click(
      await screen.findByRole('button', { name: /Make new codes/ })
    )
    expect(
      await screen.findByText(/The new codes got lost on the way/)
    ).toBeVisible()
  })
})
