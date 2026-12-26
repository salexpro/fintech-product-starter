import { customerAccountCode, PLATFORM_ACCOUNTS } from '../ledger/accounts'
import type { CustomerBalance } from '../ledger/customer-balance'
import { credit, debit } from '../ledger/journal'
import { acusdFor, defineTemplate } from '../ledger/templates'
import { ASSETS } from '../money/assets'
import { rescale } from '../money/decimal'
import type { PersonaKey } from './personas'

/**
 * Every visitor is the same Jordan, so one of them can spend what the next
 * one came for. When someone signs in as a customer of the demo whose
 * money has run low, the demo fills it up again, through the ledger
 * (src/server/demo/top-up.ts).
 */

/** When to fill a balance up, and to what. In minor units of the asset. */
interface Float {
  below: bigint
  to: bigint
}

/**
 * Whose balances are filled up. Jordan's ACUSD is when it is good for fewer
 * than eight tours of 25.00, and is good for eighty after. Sam is left out on
 * purpose, as a customer before the identity check, who has nothing.
 */
export const DEMO_FLOATS: Partial<
  Record<PersonaKey, { USD: Float; ACUSD?: Float }>
> = {
  jordan: {
    USD: { below: 200_00n, to: 1_000_00n },
    ACUSD: { below: 200_000000n, to: 2_000_000000n },
  },
  dana: { USD: { below: 500_00n, to: 2_400_00n } },
}

/** What to add, both in cents: ACUSD is made from dollars, one to one. */
export interface TopUpAmounts {
  usd: bigint
  acusd: bigint
}

/**
 * What this person is short of, or null for one who has enough. Only what
 * they can spend counts: money set aside for something under way comes
 * back or is gone.
 */
export function shortfallOf(
  persona: PersonaKey,
  balances: readonly Pick<CustomerBalance, 'asset' | 'available'>[]
): TopUpAmounts | null {
  const floats = DEMO_FLOATS[persona]
  if (!floats) return null
  const missing = (code: 'USD' | 'ACUSD', float: Float | undefined) => {
    const available =
      balances.find(({ asset }) => asset.code === code)?.available ?? 0n
    return float && available < float.below ? float.to - available : 0n
  }
  const usd = missing('USD', floats.USD)
  const acusd = rescale(
    missing('ACUSD', floats.ACUSD),
    ASSETS.ACUSD.scale,
    ASSETS.USD.scale,
    'down'
  )
  return usd === 0n && acusd === 0n ? null : { usd, acusd }
}

const bank = PLATFORM_ACCOUNTS.bank.code
const reserve = PLATFORM_ACCOUNTS.reserve.code
const supply = PLATFORM_ACCOUNTS.circulation.code

/**
 * The journal of a top-up. It is the demo's own, and not one of the
 * templates a product posts (src/domain/ledger/templates).
 *
 * It books what a deposit and a conversion would once both are over: the
 * dollars are at the bank, and those behind the new ACUSD in the reserve.
 * So the bank still holds every dollar the platform owes, and the reserve
 * backs every token.
 */
export const demoToppedUp = defineTemplate(
  'demo.topped_up',
  ({
    topUpId,
    customerId,
    usd,
    acusd,
  }: { topUpId: string; customerId: string } & TopUpAmounts) => {
    const customer = customerAccountCode(customerId)
    const tokens = acusdFor(acusd)
    return {
      reference: topUpId,
      entries: [
        debit(bank, 'USD', 'available', usd + acusd),
        ...(usd > 0n ? [credit(customer, 'USD', 'available', usd)] : []),
        ...(acusd > 0n
          ? [
              credit(reserve, 'USD', 'reserved', acusd),
              debit(supply, 'ACUSD', 'circulation', tokens),
              credit(customer, 'ACUSD', 'available', tokens),
            ]
          : []),
      ],
    }
  }
)
