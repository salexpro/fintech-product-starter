import 'server-only'

import { eq } from 'drizzle-orm'

import type { Permission } from '~domain/authz/permissions'
import type { Recipient, WalletHolder } from '~domain/travel-rule/details'
import { TRAVEL_RULE_DECIDE_PERMISSION } from '~domain/travel-rule/ops-gate'
import type { Executor } from '~server/db/client'
import { travelRuleParties, travelRuleRecords } from '~server/db/schema'

export interface DeclaredWallet {
  heldBy: WalletHolder
  providerName: string | null
  recipient: Recipient
  recipientName: string | null
}

/** Who reads it, and whether a read or a write answers them. */
export interface DeclarationReader {
  permissions: readonly Permission[]
  answers: 'read' | 'write'
}

/**
 * Whose wallet a send goes to, as its customer said, for whoever compares
 * that with a watch list. Null for a transfer that has no such record.
 *
 * The name of another person goes by the rule of the record's own page
 * (travelRuleView): only to a role that decides records, and only in a
 * read, since the answer of a write is kept for a replay.
 */
export async function declaredWallet(
  db: Executor,
  transferId: string,
  reader: DeclarationReader
): Promise<DeclaredWallet | null> {
  if (!reader.permissions.includes('ops:travel-rule:read')) return null
  const { heldBy, providerName, recipient } = travelRuleRecords
  const [record] = await db
    .select({
      heldBy,
      providerName,
      recipient,
      recipientName: travelRuleParties.recipientName,
    })
    .from(travelRuleRecords)
    .leftJoin(
      travelRuleParties,
      eq(travelRuleParties.transferId, travelRuleRecords.transferId)
    )
    .where(eq(travelRuleRecords.transferId, transferId))
  if (!record) return null
  const namesOther =
    record.recipient === 'other' &&
    reader.answers === 'read' &&
    reader.permissions.includes(TRAVEL_RULE_DECIDE_PERMISSION)
  return {
    ...record,
    recipientName: namesOther ? record.recipientName : null,
  }
}
