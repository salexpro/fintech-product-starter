import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { balancesQueryKey } from '~components/balances/balances-query'
import { problem, renderWith } from '~components/transfers/test-helpers'
import {
  ORDER_DISPLAY_LABELS,
  ORDER_DISPLAY_STATES,
} from '~domain/orders/order'

import { OrderDetail, orderSteps } from './OrderDetail'
import { orderPill, orderStatusText } from './order-status'
import { orderQueryOptions } from './queries'
import { order } from './test-orders'
import type { ApiOrder, ApiOrderFill, ApiTimelineEntry } from './types'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const ORDER_ID = order().id

const placedStep: ApiTimelineEntry = {
  id: '1',
  state: 'created',
  at: '2026-03-01T10:00:00.000Z',
  title: 'Order placed',
  description: 'The dollars for it are set aside.',
  tone: 'done',
}
const sentStep: ApiTimelineEntry = {
  id: '2',
  state: 'submitted',
  at: '2026-03-01T10:00:01.000Z',
  title: 'Sent to the broker',
  description: 'Waiting for it to fill.',
  tone: 'current',
}

const fill: ApiOrderFill = {
  id: '0193a5b0-7c1e-7d3a-9f4e-000000000001',
  quantity: '2.000000',
  price: '128.5000',
  amount: '257.00',
  executedAt: '2026-03-01T10:00:20.000Z',
}

function renderDetail(
  data: {
    order: ApiOrder
    fills?: ApiOrderFill[]
    timeline?: ApiTimelineEntry[]
  },
  options: { withLiveRegion?: boolean } = {}
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(orderQueryOptions(ORDER_ID).queryKey, {
    fills: [],
    timeline: [placedStep, sentStep],
    ...data,
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const detail = <OrderDetail orderId={ORDER_ID} />
  const view = render(
    <QueryClientProvider client={client}>
      {options.withLiveRegion ? <LiveRegion>{detail}</LiveRegion> : detail}
    </QueryClientProvider>
  )
  return { ...view, client, invalidate }
}

describe('the status of an order', () => {
  it('has a pill for every state a customer is shown', () => {
    for (const state of ORDER_DISPLAY_STATES) {
      expect(orderPill(state).label).toBe(ORDER_DISPLAY_LABELS[state])
    }
    expect(orderPill('filled').status).toBe('settled')
    expect(orderPill('rejected').status).toBe('failed')
  })

  it('says what is true of the fills in every state', () => {
    expect(orderStatusText(order())).toBe('Open. Nothing has filled yet.')
    expect(
      orderStatusText(
        order({
          state: 'partially_filled',
          displayState: 'partially_filled',
          filledQuantity: '0.885000',
        })
      )
    ).toBe('Part of it has filled. The rest is still open at the broker.')
    expect(
      orderStatusText(
        order({ displayState: 'cancelling', cancelRequested: true })
      )
    ).toBe('Asked to cancel. The broker may still fill some of it first.')
    expect(
      orderStatusText(
        order({ state: 'filled', displayState: 'filled', group: 'done' })
      )
    ).toBe('Filled in full.')
    expect(
      orderStatusText(
        order({
          state: 'expired',
          displayState: 'expired',
          group: 'closed',
          reason: 'From the server.',
        })
      )
    ).toBe('From the server.')
  })

  it('adds the fill still to come while the order is open, and only then', () => {
    expect(orderSteps(order(), [placedStep]).at(-1)).toMatchObject({
      title: 'Filled',
      tone: 'upcoming',
    })
    expect(
      orderSteps(order({ state: 'filled' }), [placedStep]).map((s) => s.title)
    ).toEqual(['Order placed'])
  })
})

describe('OrderDetail', () => {
  it('shows an open order as open, with a way to cancel it and nothing filled', () => {
    renderDetail({ order: order() })
    expect(screen.getByRole('heading', { name: 'Acme Robotics' })).toBeVisible()
    expect(screen.getByText('Open', { selector: '*' })).toBeVisible()
    expect(screen.getByText('Open. Nothing has filled yet.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cancel order' })).toBeEnabled()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText('Set aside').parentElement).toHaveTextContent(
      '$261.94'
    )
    expect(screen.getByText('Cost so far')).toBeVisible()

    const steps = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining('Order placed'),
      expect.stringContaining('Sent to the broker'),
      expect.stringContaining('Filled'),
    ])
  })

  it('says what is still set aside once a part has filled', () => {
    renderDetail({
      order: order({
        state: 'partially_filled',
        displayState: 'partially_filled',
        filledQuantity: '1.000000',
        filledAmount: '128.50',
      }),
      fills: [{ ...fill, quantity: '1.000000', amount: '128.50' }],
    })
    // $261.94 less what the fill cost
    expect(screen.getByText('Set aside').parentElement).toHaveTextContent(
      '$133.44'
    )
  })

  it('shows a filled order with its fill, and loads the balances again', () => {
    const { invalidate } = renderDetail({
      order: order({
        state: 'filled',
        displayState: 'filled',
        group: 'done',
        filledQuantity: '2.000000',
        filledAmount: '257.00',
      }),
      fills: [fill],
    })
    expect(screen.getByText('Filled in full.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
    const [, row] = within(screen.getByRole('table')).getAllByRole('row')
    expect(row).toHaveTextContent('2 ACME')
    expect(row).toHaveTextContent('$128.5000')
    expect(row).toHaveTextContent('$257.00')
    // Ended: the total, and nothing set aside any more
    expect(screen.getByText('Cost').parentElement).toHaveTextContent('$257.00')
    expect(screen.queryByText('Cost so far')).toBeNull()
    expect(screen.queryByText('Set aside')).toBeNull()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: balancesQueryKey })
  })

  it('shows each fill as a stacked row on a phone, and as a table from the small breakpoint up', () => {
    // A fill this wide needed more than the card has at 320 px as a table
    const wide: ApiOrderFill = {
      ...fill,
      quantity: '66.123456',
      price: '126.7266',
      amount: '8379.61',
    }
    renderDetail({
      order: order({
        state: 'filled',
        displayState: 'filled',
        group: 'done',
        quantity: '66.123456',
        filledQuantity: '66.123456',
        filledAmount: '8379.61',
      }),
      fills: [wide],
    })
    expect(screen.getByRole('table').parentElement).toHaveClass(
      'hidden',
      'sm:block'
    )
    const stacked = screen.getByRole('list', { name: 'Fills of this order' })
    expect(stacked).toHaveClass('sm:hidden')
    const [row] = within(stacked).getAllByRole('listitem')
    const [shares, amount] = Array.from(row.children)
    // Quantity and price on one line, the amount under it
    expect(shares).toHaveTextContent('66.123456 ACME at $126.7266')
    expect(amount).toHaveTextContent('$8,379.61')
  })

  it('says why a rejected order ended, in words', () => {
    renderDetail({
      order: order({
        state: 'rejected',
        displayState: 'rejected',
        group: 'closed',
        reasonCode: 'BROKER_REJECTED',
        reason: 'The broker did not accept this order.',
      }),
    })
    expect(
      screen.getByText('The broker did not accept this order.')
    ).toBeVisible()
    expect(screen.queryByText('BROKER_REJECTED')).toBeNull()
    // Everything came back: no amount is shown as set aside
    expect(screen.queryByText('Set aside')).toBeNull()
  })

  it('shows an order being cancelled as cancelling, without a second button', () => {
    renderDetail({
      order: order({ displayState: 'cancelling', cancelRequested: true }),
    })
    expect(
      screen.getByText(
        'Asked to cancel. The broker may still fill some of it first.'
      )
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
  })

  it('keeps a loaded order on screen when asking again fails, and says so', async () => {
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
    const { client } = renderDetail({ order: order() })
    await act(() =>
      client.refetchQueries({ queryKey: orderQueryOptions(ORDER_ID).queryKey })
    )
    expect(
      await screen.findByText('This did not refresh. It shows the last answer.')
    ).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Acme Robotics' })).toBeVisible()
    expect(screen.queryByText('The order did not load')).toBeNull()
  })

  it('says plainly when there is no such order, and offers no retry', async () => {
    fetchMock.mockImplementation(async () =>
      problem(404, 'NOT_FOUND', { title: 'Not found' })
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    renderWith(<OrderDetail orderId={ORDER_ID} />, client)
    expect(
      await screen.findByText('There is no order with this id')
    ).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'See your orders' })
    ).toHaveAttribute('href', '/app/orders')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('moves focus to the order after a cancel, and says what happened', async () => {
    // The order is open until the server has the cancel
    let asked = false
    const answer = (body: unknown, status: number) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    fetchMock.mockImplementation(async (request) => {
      const cancelling = order({
        displayState: 'cancelling',
        cancelRequested: true,
      })
      if ((request as Request).method === 'POST') {
        asked = true
        return answer({ order: cancelling }, 202)
      }
      return answer(
        {
          order: asked ? cancelling : order(),
          fills: [],
          timeline: [placedStep, sentStep],
        },
        200
      )
    })
    renderDetail({ order: order() }, { withLiveRegion: true })
    await userEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
    )
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Acme Robotics' })
      )
    )
    expect(screen.getByRole('status')).toHaveTextContent(
      'Asked to cancel. The broker may still fill some of it first.'
    )
  })

  it('sends one cancel for two clicks in the same frame', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    fetchMock.mockImplementation(async (request) => {
      if ((request as Request).method === 'POST') {
        await held
        return new Response(
          JSON.stringify({
            order: order({ displayState: 'cancelling', cancelRequested: true }),
          }),
          { status: 202, headers: { 'content-type': 'application/json' } }
        )
      }
      // The order is read again after the cancel. It answers, so the
      // first cancel settles and a second one would go out after it
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'INTERNAL',
          detail: 'Something went wrong.',
        }),
        {
          status: 500,
          headers: { 'content-type': 'application/problem+json' },
        }
      )
    })
    renderDetail({ order: order() })
    const button = screen.getByRole('button', { name: 'Cancel order' })
    // Two clicks before React has rendered anything in between: the
    // handler is called twice, as the disabled button cannot stop that
    const propsKey = Object.keys(button).find((key) =>
      key.startsWith('__reactProps')
    )!
    const props = (button as unknown as Record<string, unknown>)[propsKey] as {
      onClick: (event: unknown) => void
    }
    act(() => {
      props.onClick({ preventDefault() {} })
      props.onClick({ preventDefault() {} })
    })
    const posts = () =>
      fetchMock.mock.calls.filter(
        ([request]) => (request as Request).method === 'POST'
      )
    await waitFor(() => expect(posts()).toHaveLength(1))
    release()
    // The first cancel settles once the order was read again
    const gets = () =>
      fetchMock.mock.calls.filter(
        ([request]) => (request as Request).method === 'GET'
      )
    await waitFor(() => expect(gets().length).toBeGreaterThan(0))
    // Give a second send time to show itself
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(posts()).toHaveLength(1)
  })

  it('asks to cancel, and shows only what the server answers', async () => {
    fetchMock.mockImplementation(async (request) =>
      (request as Request).method === 'POST'
        ? new Response(
            JSON.stringify({
              order: order({
                displayState: 'cancelling',
                cancelRequested: true,
              }),
            }),
            { status: 202, headers: { 'content-type': 'application/json' } }
          )
        : never()
    )
    renderDetail({ order: order() })
    await userEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([request]) =>
            (request as Request).method === 'POST' &&
            new URL((request as Request).url).pathname ===
              `/api/v1/orders/${ORDER_ID}/cancel`
        )
      ).toBe(true)
    )
    // The order on screen is still the one the server last sent
    expect(screen.getByText('Open. Nothing has filled yet.')).toBeVisible()
  })
})
