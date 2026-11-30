import {
  getAsset,
  INSTRUMENTS,
  type InstrumentSymbol,
} from '~domain/money/assets'
import { listInstrumentsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { quotesAt, quoteView, withOrderProblems } from '~server/orders'

const SYMBOLS = Object.keys(INSTRUMENTS) as InstrumentSymbol[]

export const GET = defineRoute(listInstrumentsContract)(async ({ now }) => {
  const quotes = await withOrderProblems(() => quotesAt(SYMBOLS, now))
  return {
    status: 200,
    body: {
      instruments: SYMBOLS.map((symbol, index) => {
        const instrument = INSTRUMENTS[symbol]
        return {
          symbol,
          name: instrument.name,
          baseAsset: instrument.baseAsset,
          quoteAsset: instrument.quoteAsset,
          priceScale: instrument.priceScale,
          quantityScale: getAsset(instrument.baseAsset).scale,
          quote: quoteView(quotes[index]),
        }
      }),
    },
  }
})
