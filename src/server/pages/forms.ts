import 'server-only'

import type { DehydratedState } from '@tanstack/react-query'

import { formatDecimal } from '~domain/money/decimal'
import { FUNDING_SOURCES } from '~domain/transfers/funding-sources'
import {
  CONVERSION_AGGREGATE,
  conversionTimeline,
  conversionView,
  findCustomerConversion,
} from '~server/conversions'
import type { Db } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { readSnapshot } from '~server/db/snapshot'
import { getRouteRuntime } from '~server/http/runtime'
import { customerBalances } from '~server/ledger/balances'
import { limitsOf } from '~server/limits/room'
import { timelineOf } from '~server/transitions/record'

import { conversionsSeed, transfersSeed } from './customer-seeds'
import { answered, seededState, seedOf } from './seed'

/** One conversion with its steps, both of the same moment. */
const conversionSeed = (db: Db, customerId: string, conversionId: string) =>
  seedOf(
    '/api/v1/conversions/{conversionId}',
    { params: { path: { conversionId } } },
    () =>
      readSnapshot(db, async (tx) => {
        const found = await findCustomerConversion(tx, customerId, conversionId)
        if (!found) return null
        const moves = await timelineOf(tx, CONVERSION_AGGREGATE, found.id)
        return {
          conversion: conversionView(found),
          timeline: conversionTimeline(found, moves),
        }
      })
  )

/**
 * What a form that moves money asks for first: the accounts to choose
 * from, what there is to spend, and the latest transfers and conversions
 * beside it, or the one conversion the page is open at. What the customer
 * may do is left to the browser: until it has the answer the form stays
 * off, so it cannot be sent before the page is live.
 *
 * A form that goes by the limits over time gets those too. In the demo they
 * are those of the browser that asks, so it hands over the request's headers.
 */
export function formState(
  db: Db,
  customerId: string,
  {
    latest,
    conversionId = null,
    limits,
  }: {
    latest: number
    conversionId?: string | null
    limits?: { headers: Pick<Headers, 'get'> }
  }
): Promise<DehydratedState> {
  return seededState([
    seedOf('/api/v1/balances', {}, async () => ({
      balances: (await customerBalances(db, customerId)).map(
        ({ asset, available, pending, locked }) => ({
          asset,
          available: formatDecimal(available, asset.scale),
          pending: formatDecimal(pending, asset.scale),
          locked: formatDecimal(locked, asset.scale),
        })
      ),
    })),
    answered(
      '/api/v1/funding-sources',
      {},
      { fundingSources: [...FUNDING_SOURCES] }
    ),
    limits
      ? seedOf('/api/v1/me/limits', {}, () =>
          limitsOf(db, {
            customerId,
            now: getRouteRuntime().now(),
            journey: journeyCallerOf(limits),
          })
        )
      : null,
    transfersSeed(db, customerId, latest),
    conversionsSeed(db, customerId, latest),
    conversionId ? conversionSeed(db, customerId, conversionId) : null,
  ])
}
