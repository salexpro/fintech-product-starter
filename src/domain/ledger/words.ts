/** A journal kind in words: `deposit.settled.reverted` as "Deposit settled, undone". */
export function journalKindWords(kind: string): string {
  const reverted = kind.endsWith('.reverted')
  const base = (reverted ? kind.slice(0, -'.reverted'.length) : kind)
    .replace(/[._]+/g, ' ')
    .trim()
  const words = base.charAt(0).toUpperCase() + base.slice(1)
  return reverted ? `${words}, undone` : words
}

/**
 * What staff read when an earlier decision about a record reached the
 * ledger, and the record does not say so. `moved` are the kinds of its
 * journals: they are what tells a person which decision it was.
 */
export const ledgerAheadMessage = (moved: readonly string[]): string =>
  `An earlier decision about this record may have gone through already. The ledger shows it (${moved.map(journalKindWords).join('; ')}) and the record does not. This one changed nothing. Wait a minute and load the page again. If it looks the same, make that earlier decision again: no money moves twice.`
