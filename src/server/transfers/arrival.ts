import 'server-only'

import type { TransferRail } from '~domain/transfers/transfer'
import { custodyProvider } from '~server/providers/custody'
import { MOCK_ADAPTER } from '~server/providers/kinds'
import { mockSettleSeconds } from '~server/providers/mock'
import { railsProvider } from '~server/providers/rails'

/**
 * How long a transfer usually takes, in seconds, for a screen that says
 * when to expect it. Null when nobody has said.
 *
 * A mock knows its own delay. A bank or a custodian makes no such promise
 * in its port, so with a real adapter the screens say nothing until you
 * write here what yours takes. A send to an address waits twice: for the
 * provider that receives it to take the names, and for the network.
 */
export function usualSeconds(rail: TransferRail): number | null {
  if (rail === 'bank') {
    return railsProvider.selected() === MOCK_ADAPTER
      ? mockSettleSeconds()
      : null
  }
  return custodyProvider.selected() === MOCK_ADAPTER
    ? 2 * mockSettleSeconds()
    : null
}
