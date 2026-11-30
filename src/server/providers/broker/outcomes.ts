import 'server-only'

import { defineMagicAmounts } from '../mock/magic'

/**
 * The magic quantities of the mock broker. The digits are of the
 * quantity in share units, which have six decimals, so `130000` is a
 * quantity that ends in .13, such as 1.13 or 20.13 shares.
 *
 * docs/providers/broker.md prints this table.
 */
export const brokerOutcomes = defineMagicAmounts([
  {
    endsWith: '130000',
    outcome: 'rejected',
    description:
      'The broker takes the order and then rejects it. Nothing fills, and everything that was set aside comes back',
  },
  {
    endsWith: '770000',
    outcome: 'partial',
    description:
      'The broker fills half of the order and leaves the rest open, until it is cancelled (by the product for a market order, after 15 minutes) or, for a limit order, expires',
  },
])

export type BrokerOutcome = NonNullable<
  ReturnType<typeof brokerOutcomes.outcomeOf>
>
