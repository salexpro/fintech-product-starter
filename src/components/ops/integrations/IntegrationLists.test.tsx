import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { rowsOf } from '~test/support/table-rows'

import type { ApiKey, WebhookEndpoint } from './integrations-query'
import { ApiKeysList, WebhookEndpointsList } from './IntegrationLists'

const by = { id: 'user_avery', name: 'Avery Kim' }
const key: ApiKey = {
  id: '11111111-0000-4000-8000-000000000001',
  name: 'Bookkeeping',
  prefix: 'sk_demo_ab12',
  scopes: ['transfers:read'],
  state: 'active',
  createdBy: by,
  createdAt: '2025-03-02T09:00:00.000Z',
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  previousValidUntil: null,
  version: 1,
  actions: { rotate: { allowed: true }, revoke: { allowed: true } },
}
const endpoint: WebhookEndpoint = {
  id: '22222222-0000-4000-8000-000000000001',
  url: 'https://partner.example.test/hooks/acme',
  eventTypes: ['transfer.settled'],
  status: 'paused',
  createdBy: by,
  createdAt: '2025-03-02T09:00:00.000Z',
  previousSecretUntil: null,
  deliveries: { waiting: 3, failed: 1 },
  version: 1,
  actions: {
    pause: { allowed: true },
    resume: { allowed: true },
    rotateSecret: { allowed: true },
  },
}

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })
beforeEach(() => {
  fetchMock.mockReset()
})

const show = (list: ReactNode) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {list}
    </QueryClientProvider>
  )

describe('ApiKeysList', () => {
  it('has each key with its prefix, whether it works, and when it was used and ends', async () => {
    fetchMock.mockResolvedValue(
      answer({
        keys: [
          key,
          {
            ...key,
            id: '11111111-0000-4000-8000-000000000002',
            name: 'Reports',
            state: 'expired',
            lastUsedAt: '2025-03-04T12:00:00.000Z',
            expiresAt: '2025-03-05T12:00:00.000Z',
          },
        ],
        nextCursor: null,
      })
    )
    show(<ApiKeysList />)
    const table = await screen.findByRole('table')
    expect(rowsOf(table)).toEqual([
      ['Name', 'Prefix', 'State', 'Last used', 'Expires'],
      ['Bookkeeping', 'sk_demo_ab12', 'Active', 'Not used yet', 'Never'],
      ['Reports', 'sk_demo_ab12', 'Expired', 'Mar 4, 2025', 'Mar 5, 2025'],
    ])
    expect(
      within(table).getByRole('link', { name: 'Bookkeeping' })
    ).toHaveAttribute('href', `/ops/integrations/keys/${key.id}`)
    expect(screen.queryByText(/The newest 25/)).toBeNull()
  })

  it('says that there are older ones, since it has no pages', async () => {
    fetchMock.mockResolvedValue(answer({ keys: [key], nextCursor: 'more' }))
    show(<ApiKeysList />)
    expect(
      await screen.findByText(/^The newest 25 keys are shown\./)
    ).toBeVisible()
  })

  it('says that they did not load, and loads them on request', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({ title: 'Internal Server Error', status: 500 }, 500)
    )
    show(<ApiKeysList />)
    expect(await screen.findByText('The keys did not load')).toBeVisible()
    fetchMock.mockResolvedValue(answer({ keys: [], nextCursor: null }))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No API keys yet')).toBeVisible()
  })
})

describe('WebhookEndpointsList', () => {
  it('has each endpoint with its state and what did not arrive', async () => {
    fetchMock.mockResolvedValue(
      answer({ endpoints: [endpoint], nextCursor: null })
    )
    show(<WebhookEndpointsList />)
    const table = await screen.findByRole('table')
    expect(rowsOf(table)).toEqual([
      ['URL', 'Status', 'Waiting', 'Failed'],
      ['https://partner.example.test/hooks/acme', 'Paused', '3', '1'],
    ])
    expect(within(table).getByRole('link')).toHaveAttribute(
      'href',
      `/ops/integrations/webhooks/${endpoint.id}`
    )
  })
})
