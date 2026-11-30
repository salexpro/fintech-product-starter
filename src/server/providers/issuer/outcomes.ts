import 'server-only'

import { defineMagicAmounts } from '../mock/magic'

/**
 * The magic amounts of the mock issuer. The digits are of the dollar
 * amount in cents, so `13` is an amount that ends in 13 cents, such as
 * 20.13, for a mint and for a burn.
 *
 * docs/providers/issuer.md prints this table.
 */
export const issuerOutcomes = defineMagicAmounts([
  {
    endsWith: '13',
    outcome: 'rejected',
    description:
      'The issuer refuses the request when it is submitted. The conversion fails, and the lock is undone',
  },
  {
    endsWith: '66',
    outcome: 'chain_failed',
    description:
      'The issuer accepts the request, and the chain does not confirm it. The conversion fails after it was submitted, and every step is undone',
  },
])

export type IssuerOutcome = NonNullable<
  ReturnType<typeof issuerOutcomes.outcomeOf>
>
