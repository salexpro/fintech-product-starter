import { getPriceHistoryContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { priceChart, priceChartView, withOrderProblems } from '~server/orders'

export const GET = defineRoute(getPriceHistoryContract)(async ({
  params,
  query,
  now,
}) => {
  const { symbol } = params
  const points = await withOrderProblems(() =>
    priceChart(symbol, query.range, now)
  )
  return { status: 200, body: priceChartView(symbol, query.range, points) }
})
