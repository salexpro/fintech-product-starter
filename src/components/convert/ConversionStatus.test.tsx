import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { balancesQueryKey } from '~components/balances/balances-query'
import { CONVERSION_DISPLAY_STATES } from '~domain/conversions/conversion'

import {
  ConversionStatus,
  conversionPill,
  conversionSteps,
} from './ConversionStatus'
import { conversionQueryOptions } from './queries'
import type { ApiConversion, ApiTimelineEntry } from './types'

const fetchMock = vi.fn<typeof fetch>(() => new Promise(() => {}))
vi.stubGlobal('fetch', fetchMock)

const ID = '0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2b'

const conversion = (overrides: Partial<ApiConversion> = {}): ApiConversion => ({
  id: ID,
  direction: 'mint',
  from: 'USD',
  to: 'ACUSD',
  usdAmount: '120.00',
  acusdAmount: '120.000000',
  state: 'submitted',
  displayState: 'in_progress',
  reasonCode: null,
  reason: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-01T10:00:01.000Z',
  version: 2,
  ...overrides,
})

const requested: ApiTimelineEntry = {
  id: '1',
  state: 'locked',
  at: '2026-03-01T10:00:00.000Z',
  title: 'Requested',
  description: 'The dollars for it are set aside.',
  tone: 'done',
}
const sent: ApiTimelineEntry = {
  id: '2',
  state: 'submitted',
  at: '2026-03-01T10:00:01.000Z',
  title: 'Sent to the issuer',
  tone: 'current',
}

function renderStatus(data: {
  conversion: ApiConversion
  timeline: ApiTimelineEntry[]
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(conversionQueryOptions(ID).queryKey, data)
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <ConversionStatus conversionId={ID} />
    </QueryClientProvider>
  )
  return { invalidate, client }
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(() => new Promise(() => {}))
})

describe('the status of a conversion', () => {
  it('has a pill for every state a customer is shown', () => {
    for (const state of CONVERSION_DISPLAY_STATES) {
      expect(conversionPill(state).label).toBeTruthy()
    }
  })

  it('adds the steps still to come while it is in progress', () => {
    expect(
      conversionSteps(conversion({ state: 'locked' }), [requested]).map(
        (step) => [step.title, step.tone]
      )
    ).toEqual([
      ['Requested', 'done'],
      ['Sent to the issuer', 'upcoming'],
      ['Done', 'upcoming'],
    ])
    expect(
      conversionSteps(conversion({ state: 'confirmed' }), [requested])
    ).toHaveLength(1)
  })

  it('shows one in progress as in progress, with what it gives and its timeline', () => {
    const { invalidate } = renderStatus({
      conversion: conversion(),
      timeline: [requested, sent],
    })
    expect(
      screen.getByRole('heading', { name: 'Dollars to ACUSD' })
    ).toBeVisible()
    expect(
      screen.getByText('In progress. This page updates by itself.')
    ).toBeVisible()
    expect(screen.getByText('You get').parentElement).toHaveTextContent(
      '120.00 ACUSD'
    )
    const steps = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining('Requested'),
      expect.stringContaining('Sent to the issuer'),
      expect.stringContaining('Done'),
    ])
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('says why one failed, that the money is back, and loads the balances again', () => {
    const { invalidate } = renderStatus({
      conversion: conversion({
        state: 'failed',
        displayState: 'failed',
        reasonCode: 'CHAIN_FAILED',
        reason: 'The conversion did not complete on chain.',
      }),
      timeline: [requested, sent],
    })
    expect(
      screen.getByText(
        'The conversion did not complete on chain. Everything that was set aside is back in your balance.'
      )
    ).toBeVisible()
    expect(screen.queryByText('CHAIN_FAILED')).toBeNull()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: balancesQueryKey })
    // Nothing was got: no row says what it gives
    expect(screen.queryByText('You get')).toBeNull()
    expect(screen.queryByText('You give')).toBeNull()
    expect(
      screen.getByText('Asked to convert').parentElement
    ).toHaveTextContent('$120.00')
  })

  it('keeps a loaded conversion on screen when asking again fails, and says so', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Service Unavailable',
            status: 503,
            code: 'SERVICE_UNAVAILABLE',
            detail: 'Try again shortly.',
          }),
          {
            status: 503,
            headers: { 'content-type': 'application/problem+json' },
          }
        )
    )
    const { client } = renderStatus({
      conversion: conversion(),
      timeline: [requested, sent],
    })
    await act(() =>
      client.refetchQueries({ queryKey: conversionQueryOptions(ID).queryKey })
    )
    expect(
      await screen.findByText('This did not refresh. It shows the last answer.')
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'Dollars to ACUSD' })
    ).toBeVisible()
    expect(screen.queryByText('The conversion did not load')).toBeNull()
  })

  it('takes focus once it has loaded, when it was just made', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ conversion: conversion(), timeline: [requested] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <ConversionStatus conversionId={ID} focusOnLoad />
      </QueryClientProvider>
    )
    const heading = await screen.findByRole('heading', {
      name: 'Dollars to ACUSD',
    })
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })

  it('says what one that went through gave and got, in the past', () => {
    renderStatus({
      conversion: conversion({ state: 'confirmed', displayState: 'confirmed' }),
      timeline: [requested, sent],
    })
    expect(screen.getByText('You gave').parentElement).toHaveTextContent(
      '$120.00'
    )
    expect(screen.getByText('You got').parentElement).toHaveTextContent(
      '120.00 ACUSD'
    )
    expect(screen.queryByText('You get')).toBeNull()
  })
})
