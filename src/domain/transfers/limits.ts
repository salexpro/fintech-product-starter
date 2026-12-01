import { formatMoney } from '../money/format'
import type { TransferAsset, TransferKind } from './transfer'

/**
 * The smallest and largest amount of one transfer, in minor units of
 * the asset. They are fixed here, per kind and asset, and are the same
 * for every customer. Limits per customer or per day are a later
 * concern, and would sit next to these, not replace them.
 */
export interface AmountLimits {
  min: bigint
  max: bigint
}

export const TRANSFER_LIMITS = {
  deposit: {
    // One dollar to 25,000 dollars
    USD: { min: 1_00n, max: 25_000_00n },
  },
  withdrawal: {
    // One dollar to 10,000 dollars
    USD: { min: 1_00n, max: 10_000_00n },
    // The same in the stablecoin, which has six decimals
    ACUSD: { min: 1_000000n, max: 10_000_000000n },
  },
} as const satisfies Record<
  TransferKind,
  Partial<Record<TransferAsset, AmountLimits>>
>

/** The limits of a kind and asset, or null when that pair is not offered. */
export function limitsFor(
  kind: TransferKind,
  asset: TransferAsset
): AmountLimits | null {
  const byAsset: Partial<Record<TransferAsset, AmountLimits>> =
    TRANSFER_LIMITS[kind]
  return byAsset[asset] ?? null
}

export type AmountCheck =
  | { ok: true }
  | {
      ok: false
      code: 'NOT_OFFERED' | 'TOO_SMALL' | 'TOO_LARGE'
      /** A sentence for the amount field. */
      message: string
    }

/**
 * Whether an amount is one a transfer may carry. The answer for a
 * refusal is a sentence that names the limit, so the form can show it
 * under the field. Amounts are written as people read them: grouped,
 * with the decimals the asset shows (formatMoney).
 */
export function checkTransferAmount(
  kind: TransferKind,
  asset: TransferAsset,
  amount: bigint
): AmountCheck {
  const limits = limitsFor(kind, asset)
  if (limits === null) {
    return {
      ok: false,
      code: 'NOT_OFFERED',
      message: `A ${kind} in ${asset} is not offered.`,
    }
  }
  if (amount < limits.min) {
    return {
      ok: false,
      code: 'TOO_SMALL',
      message: `The smallest ${kind} is ${formatMoney(limits.min, asset)}.`,
    }
  }
  if (amount > limits.max) {
    return {
      ok: false,
      code: 'TOO_LARGE',
      message: `The largest ${kind} is ${formatMoney(limits.max, asset)}.`,
    }
  }
  return { ok: true }
}

/**
 * The limits of one transfer as a hint for the amount field, so a
 * person reads them before they break one. Null when the pair is not
 * offered.
 */
export function limitsHint(
  kind: TransferKind,
  asset: TransferAsset
): string | null {
  const limits = limitsFor(kind, asset)
  if (limits === null) return null
  return `From ${formatMoney(limits.min, asset)} to ${formatMoney(limits.max, asset)} per ${kind}.`
}
