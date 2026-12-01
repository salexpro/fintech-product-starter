import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { balancesQueryKey } from '~components/balances/balances-query'
import { IN_REVIEW_COPY } from '~domain/transfers/display'
import { POLL_FAST_MS, POLL_SLOWEST_MS } from '~lib/api/polling'

import {
  address,
  json,
  problem,
  renderWith,
  seededClient,
  transfer,
} from './test-helpers'
import {
  transferQueryOptions,
  type ApiTimelineEntry,
  type ApiTransfer,
} from './transfer-queries'
import { TransferStatusView } from './TransferStatusView'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

afterEach(() => vi.useRealTimers())

const id = transfer().id

const step = (
  title: string,
  tone: ApiTimelineEntry['tone'],
  n: number
): ApiTimelineEntry => ({
  id: String(n),
  state: 'created',
  at: `2026-03-01T10:00:0${n}.000Z`,
  title,
  tone,
})

/** The view, with the transfer already in the cache as the page loaded it. */
function renderView(shown: ApiTransfer, timeline: ApiTimelineEntry[] = []) {
  const client = seededClient()
  client.setQueryData(transferQueryOptions(id).queryKey, {
    transfer: shown,
    timeline,
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  renderWith(<TransferStatusView transferId={id} />, client)
  return { client, invalidate }
}

describe('TransferStatusView', () => {
  it('shows a new deposit as processing, with the amount and the steps so far', () => {
    renderView(transfer(), [step('Deposit requested', 'current', 1)])

    expect(screen.getByText('Processing')).toBeInTheDocument()
    expect(screen.getByText('$25.00')).toBeInTheDocument()
    expect(
      screen.getByText(/You can spend it once it has arrived/)
    ).toBeInTheDocument()
    const steps = screen.getByRole('list')
    expect(within(steps).getByText('Deposit requested')).toBeInTheDocument()
    expect(
      screen.getByText('Everyday checking, Example Bank, ending 4821')
    ).toBeInTheDocument()
  })

  it('shows a send to an address with its unit and the address it went to', () => {
    renderView(
      transfer({
        kind: 'withdrawal',
        rail: 'chain',
        asset: {
          code: 'ACUSD',
          name: 'Acme USD',
          kind: 'stablecoin',
          scale: 6,
        },
        amount: '25.500000',
        fundingSource: null,
        destination: {
          id: 'a1b2c3d4-0000-4000-8000-000000000001',
          label: 'My wallet',
          address: `0x${'5e'.repeat(20)}`,
        },
      })
    )
    expect(screen.getByText('25.50 ACUSD')).toBeInTheDocument()
    expect(
      screen.getByText('From your balance to an address outside the platform.')
    ).toBeInTheDocument()
    // The whole address, not only a short form behind a hover title
    expect(screen.getByText('My wallet')).toBeInTheDocument()
    expect(screen.getByText(address)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/bank account/)
  })

  it('says only that a held withdrawal is in review', () => {
    renderView(transfer({ kind: 'withdrawal', state: 'in_review' }), [
      step('Withdrawal requested', 'done', 1),
      step('In review', 'attention', 2),
    ])
    expect(screen.getAllByText('In review').length).toBeGreaterThan(0)
    expect(screen.getByText(IN_REVIEW_COPY)).toBeInTheDocument()
  })

  it('tells a returned deposit what happened to the money and what to do', () => {
    renderView(
      transfer({
        state: 'returned',
        final: true,
        failureCode: 'RETURNED',
        completedAt: '2026-03-01T10:05:00.000Z',
      })
    )
    expect(screen.getByText('Returned')).toBeInTheDocument()
    expect(
      screen.getByText('Your bank sent this deposit back')
    ).toBeInTheDocument()
    expect(
      screen.getByText(/^Nothing was added to your balance\./)
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Start a new deposit' })
    ).toHaveAttribute('href', '/app/deposit')
  })

  it('tells a deposit taken back after it arrived that the amount left the balance', () => {
    renderView(
      transfer({
        state: 'returned',
        final: true,
        failureCode: 'RETURNED_LATE',
        completedAt: '2026-03-03T10:05:00.000Z',
      }),
      [
        step('Money arrived', 'done', 1),
        step('Sent back by your bank', 'failed', 2),
      ]
    )
    expect(
      screen.getByText('Your bank took this deposit back')
    ).toBeInTheDocument()
    expect(
      screen.getByText(/^The amount was taken back out of your balance\./)
    ).toBeInTheDocument()
    expect(screen.queryByText(/Nothing was added/)).not.toBeInTheDocument()
  })

  it('says plainly when there is no such transfer, and offers no retry', async () => {
    fetchMock.mockImplementation(async () =>
      problem(404, 'NOT_FOUND', {
        detail: 'There is no transfer with this id.',
      })
    )
    renderWith(<TransferStatusView transferId={id} />, seededClient())

    expect(
      await screen.findByText('There is no transfer with this id')
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Try again/ })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'See your transfers' })
    ).toHaveAttribute('href', '/app/transfers')
  })

  it('tells a send stopped by a removed address that nothing was sent', () => {
    renderView(
      transfer({
        kind: 'withdrawal',
        rail: 'chain',
        asset: {
          code: 'ACUSD',
          name: 'Acme USD',
          kind: 'stablecoin',
          scale: 6,
        },
        amount: '30.000000',
        fundingSource: null,
        destination: {
          id: 'a1b2c3d4-0000-4000-8000-000000000001',
          label: 'My wallet',
          address,
        },
        state: 'failed',
        final: true,
        failureCode: 'ADDRESS_REMOVED',
      })
    )
    expect(
      screen.getByText('You removed the address of this send')
    ).toBeInTheDocument()
    expect(screen.getByText(/so nothing was sent\./)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Start a new withdrawal' })
    ).toHaveAttribute('href', '/app/withdraw')
  })

  it('tells a withdrawal refused after a review the same as any failure', () => {
    renderView(
      transfer({
        kind: 'withdrawal',
        state: 'failed',
        final: true,
        failureCode: 'NOT_COMPLETED',
      })
    )
    expect(
      screen.getByText('This withdrawal could not be completed')
    ).toBeInTheDocument()
    expect(
      screen.getByText(/^The money is in your available balance again\./)
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/review|screen/i)
  })

  it('asks again while the transfer is under way, and reads the balances once it is final', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // Ten seconds after the deposit was asked for
    vi.setSystemTime(new Date('2026-03-01T10:00:10.000Z'))
    fetchMock.mockImplementation(async () =>
      json({
        transfer: transfer({
          state: 'completed',
          final: true,
          completedAt: '2026-03-01T10:00:30.000Z',
        }),
        timeline: [step('Money arrived', 'done', 3)],
      })
    )
    const { invalidate } = renderView(transfer())
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: balancesQueryKey })

    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS + 100))

    await waitFor(() =>
      expect(screen.getByText('Completed')).toBeInTheDocument()
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: balancesQueryKey })

    // Final: nothing asks again
    const asked = fetchMock.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 3))
    expect(fetchMock.mock.calls.length).toBe(asked)
  })

  it('asks less often about a transfer that has not moved for a while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // In review for an hour
    vi.setSystemTime(new Date('2026-03-01T11:00:00.000Z'))
    fetchMock.mockImplementation(async () =>
      json({
        transfer: transfer({ kind: 'withdrawal', state: 'in_review' }),
        timeline: [step('In review', 'attention', 1)],
      })
    )
    renderView(transfer({ kind: 'withdrawal', state: 'in_review' }), [
      step('In review', 'attention', 1),
    ])

    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 5))
    expect(fetchMock).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(POLL_SLOWEST_MS))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the transfer on screen when a check fails, and says it could not update', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-03-01T10:00:10.000Z'))
    fetchMock.mockImplementation(async () =>
      problem(503, 'SERVICE_UNAVAILABLE')
    )
    renderView(transfer())

    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS + 100))

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(
      await screen.findByText(/could not check for news just now/)
    ).toBeInTheDocument()
    expect(screen.getByText('$25.00')).toBeInTheDocument()
    expect(screen.getByText('Processing')).toBeInTheDocument()
    expect(
      screen.queryByText('This transfer did not load')
    ).not.toBeInTheDocument()
  })

  it('stops asking once the server answers that the transfer is not there', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-03-01T10:00:10.000Z'))
    fetchMock.mockImplementation(async () => problem(404, 'NOT_FOUND'))
    renderView(transfer())

    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS + 100))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await act(() => vi.advanceTimersByTimeAsync(POLL_SLOWEST_MS * 3))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not ask again for a transfer that is already final', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderView(
      transfer({
        state: 'completed',
        final: true,
        completedAt: '2026-03-01T10:00:30.000Z',
      })
    )
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 3))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
