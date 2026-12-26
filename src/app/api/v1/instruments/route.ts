import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import { listInstrumentsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { instrumentViews, quotesAt, withOrderProblems } from '~server/orders'

const SYMBOLS = Object.keys(INSTRUMENTS) as InstrumentSymbol[]

export const GET = defineRoute(listInstrumentsContract)(async ({ now }) => {
  const quotes = await withOrderProblems(() => quotesAt(SYMBOLS, now))
  return { status: 200, body: { instruments: instrumentViews(quotes) } }
})
