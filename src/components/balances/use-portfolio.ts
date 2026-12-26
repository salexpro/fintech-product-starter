'use client'

import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import type { ChartRange } from '~domain/market/history'
import { pollInterval, stopOnClientError } from '~lib/api/polling'

import { hasMoneyMoving } from './balances-query'
import { isZero } from './display'
import {
  portfolioHistoryQueryOptions,
  portfolioQueryOptions,
  type ApiPortfolio,
  type ApiPosition,
} from './portfolio-queries'

/** How often a total at rest is asked for again: prices move by themselves. */
export const AT_REST_MS = 15_000

/** What is on its way or set aside, in one text that changes with it. */
const movingIn = (positions: readonly ApiPosition[]) =>
  positions
    .map(
      ({ asset, pending, due, locked }) =>
        `${asset.code}:${pending}:${due}:${locked}`
    )
    .join()

/**
 * What the customer has, asked for again by itself.
 *
 * A deposit that settles or a withdrawal that leaves changes it in the
 * background. While something is on its way or set aside, it is asked for
 * at the pace every waiting screen uses, and never less often than at
 * rest, where only the prices move.
 */
export function usePortfolio() {
  // What was moving at the last look, and since when it has looked that
  // way: the pace starts over each time it changes
  const moving = useRef<{ what: string; since: number } | null>(null)
  return useQuery({
    ...portfolioQueryOptions,
    refetchInterval: (query) => {
      const positions = query.state.data?.positions
      if (stopOnClientError(query.state.error)) return false
      if (
        !positions ||
        !(
          hasMoneyMoving(positions) ||
          hasMoneyMoving(
            positions.map(({ due }) => ({ pending: due, locked: '0' }))
          )
        )
      ) {
        moving.current = null
        return AT_REST_MS
      }
      const what = movingIn(positions)
      if (moving.current?.what !== what) {
        moving.current = { what, since: Date.now() }
      }
      const next = pollInterval({
        isFinal: false,
        lastChangedAt: moving.current.since,
        now: Date.now(),
      })
      return next === false || next > AT_REST_MS ? AT_REST_MS : next
    },
  })
}

/** What is held, without what it is worth: only money that moves changes it. */
const heldIn = ({ positions }: ApiPortfolio) =>
  positions.map(({ asset, quantity }) => `${asset.code}:${quantity}`).join()

/**
 * The past of the total, asked for again each time money has moved.
 *
 * It is `isBehind` until that answer is there. The total has the money
 * then and the past does not, so what lies between them is not what the
 * prices did, and nothing may say that it is.
 */
export function usePortfolioHistory(
  range: ChartRange,
  portfolio: ApiPortfolio | undefined
) {
  const history = useQuery(portfolioHistoryQueryOptions(range))
  // Since when it is held, on the server's clock, as the points are
  const [since, setSince] = useState<{ held: string; at: string }>()
  const held = portfolio && heldIn(portfolio)
  if (portfolio && held !== undefined && held !== since?.held) {
    setSince({ held, at: portfolio.asOf })
  }

  const readAt = history.data?.points.at(-1)?.at
  const isBehind =
    history.data !== undefined &&
    since !== undefined &&
    (readAt === undefined
      ? // Nothing to draw yet, which is right until something is held
        !!portfolio?.positions.some(({ quantity }) => !isZero(quantity))
      : readAt < since.at)

  const { refetch } = history
  useEffect(() => {
    if (isBehind) void refetch()
  }, [isBehind, since?.at, refetch])

  return { ...history, isBehind }
}
