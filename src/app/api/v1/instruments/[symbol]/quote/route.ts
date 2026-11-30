import { getQuoteContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { quoteAt, quoteView, withOrderProblems } from '~server/orders'

export const GET = defineRoute(getQuoteContract)(async ({ params, now }) => {
  const quote = await withOrderProblems(() => quoteAt(params.symbol, now))
  return { status: 200, body: quoteView(quote) }
})
