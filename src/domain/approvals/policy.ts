import { ROLE_PERMISSIONS, WRITE_PERMISSIONS } from '../authz/permissions'
import type { Role } from '../authz/roles'
import { ASSETS, isAssetCode } from '../money/assets'
import { parseDecimal } from '../money/decimal'

/**
 * Which actions of the ops console need a second person. The setting is
 * SECOND_APPROVAL_FROM: an amount in dollars as a decimal, `0` for every
 * amount, or null for off. One ACUSD counts as one dollar.
 *
 * What it does not see: a payment split under the amount, and one person
 * with two staff accounts (docs/security.md).
 */
export type SecondApprovalFrom = string | null

/** What the setting may hold: dollars, with cents at most. */
export const SECOND_APPROVAL_FROM_PATTERN = /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/

/**
 * Whether an action on this much money needs a second person. Amounts
 * are compared in minor units, at the scale of their own asset. An asset
 * that is not worth one dollar a piece cannot be compared with the
 * setting, so it always needs one.
 */
export function amountNeedsSecondPerson(
  from: SecondApprovalFrom,
  money: { asset: string; amount: bigint }
): boolean {
  if (from === null) return false
  if (!isAssetCode(money.asset)) return true
  const asset = ASSETS[money.asset]
  if (asset.kind === 'equity') return true
  return money.amount >= parseDecimal(from, asset.scale)
}

/** Whether a role lets its holder change something in the ops console. */
const actsOnRecords = (role: Role): boolean =>
  ROLE_PERMISSIONS[role].some((permission) =>
    WRITE_PERMISSIONS.includes(permission)
  )

/**
 * Whether adding these roles needs a second person: always, while the
 * setting is on, for a role that can act. Otherwise one admin could make
 * the second person themselves. Taking a role away never does.
 */
export function grantNeedsSecondPerson(
  from: SecondApprovalFrom,
  added: readonly Role[]
): boolean {
  return from !== null && added.some(actsOnRecords)
}
