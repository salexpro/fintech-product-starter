'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Middleware } from 'openapi-fetch'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { isTourMoving, reachedAt, type Tour } from '~domain/demo/tour'
import { $api, api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { clearTourMark, readTourMark, writeTourMark } from '~lib/demo/tour-mark'

const tourQuery = $api.queryOptions('get', '/api/demo/tour', {})

/** Whether a tour is on in this browser. Read again with every render. */
const isMarked = () => readTourMark(document.cookie) !== null
const watchNothing = () => () => {}

/**
 * The tour as it is now, from what the server put in the page.
 *
 * It is asked again when something may have changed: this tab wrote
 * something, the visitor opened another page, or came back from another
 * tab. While background work moves the payment it asks every two
 * seconds, and less often the longer that takes. A payment that waits
 * for the visitor asks nothing.
 */
export function useTour(initial: Tour, path: string) {
  const client = useQueryClient()
  // The router keeps a page the visitor was on, and shows it as it was when
  // they go back. The mark knows that they have left the tour meanwhile
  const isOn = useSyncExternalStore(watchNothing, isMarked, () => true)
  const [isLeft, setIsLeft] = useState(false)
  const isOver = isLeft || !isOn
  const { data, refetch } = useQuery({
    ...tourQuery,
    enabled: !isOver,
    initialData: { tour: initial },
    staleTime: 1_000,
    refetchInterval: ({ state }) => {
      const payment = state.data?.tour?.payment
      if (!payment || stopOnClientError(state.error)) return false
      return pollInterval({
        isFinal: !isTourMoving(payment.stage),
        lastChangedAt: payment.changedAt,
        now: Date.now(),
      })
    },
  })
  const tour = isOver ? null : data.tour

  // The furthest step is kept here too: the server learns of it from the
  // cookie below, with the request after
  const [reached, setReached] = useState(initial.reached)
  const now = tour === null ? null : { ...tour, reached }
  const next = now === null ? reached : reachedAt(now, path)
  if (next !== reached) setReached(next)

  useEffect(() => {
    const mark = readTourMark(document.cookie)
    if (mark && mark.reached !== reached) writeTourMark({ ...mark, reached })
  }, [reached])

  // The first page is as the server just rendered it
  const asked = useRef(path)
  useEffect(() => {
    if (isOver || asked.current === path) return
    asked.current = path
    void refetch()
  }, [isOver, path, refetch])

  useEffect(() => {
    const afterWrites: Middleware = {
      onResponse({ request, schemaPath }) {
        // Not after the demo's own: signing in as the next person opens
        // another page, and this one keeps what it says until then
        if (request.method !== 'GET' && !schemaPath.startsWith('/api/demo/')) {
          void client.invalidateQueries({ queryKey: tourQuery.queryKey })
        }
        return undefined
      },
    }
    api.use(afterWrites)
    return () => api.eject(afterWrites)
  }, [client])

  return {
    tour: now,
    /** Ends the tour in this browser, in every tab. */
    end: () => {
      clearTourMark()
      setIsLeft(true)
    },
  }
}
