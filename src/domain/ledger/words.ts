/** What the first words of a kind mean, for the ones that only we would know. */
const SHORT_FOR: readonly [RegExp, string][] = [
  [/^conversion\.mint\b/, 'conversion to ACUSD'],
  [/^conversion\.burn\b/, 'conversion to dollars'],
  [/^trade\.(buy|sell)\b/, '$1'],
]

/** A journal kind in words: `deposit.settled.reverted` as "Deposit settled, undone". */
export function journalKindWords(kind: string): string {
  const reverted = kind.endsWith('.reverted')
  const base = SHORT_FOR.reduce(
    (words, [start, meaning]) => words.replace(start, meaning),
    reverted ? kind.slice(0, -'.reverted'.length) : kind
  )
    .replace(/[._]+/g, ' ')
    .trim()
  const words = base.charAt(0).toUpperCase() + base.slice(1)
  return reverted ? `${words}, undone` : words
}

/**
 * What an earlier decision did to the money, by the first kind of journal that
 * fits, and the button that makes it again.
 */
const EARLIER: readonly { kind: RegExp; did: string; button: string }[] = [
  {
    kind: /^withdrawal\.locked\.reverted$/,
    did: 'The customer has the money of this withdrawal back.',
    button: 'Mark failed again, or Reject for a Travel Rule record',
  },
  {
    kind: /^deposit\..+\.reverted$/,
    did: 'The money of this deposit is out of the balance of the customer again.',
    button: 'Mark returned or Mark failed again, whichever it was',
  },
  {
    kind: /^trade\./,
    did: 'The ledger has a fill or the end of this order that the order does not show.',
    button: 'Cancel at the broker again, which asks the broker once more',
  },
]

/**
 * What staff read when an earlier decision about a record reached the
 * ledger, and was lost before the record was saved. `moved` are the kinds of
 * its journals: they are what tells which decision it was.
 */
export function ledgerAheadMessage(moved: readonly string[]): string {
  const earlier = EARLIER.find(({ kind }) =>
    moved.some((one) => kind.test(one))
  )
  return [
    earlier?.did ??
      'The ledger has moved money that this record does not show.',
    'An earlier decision did that, and was lost before it was saved.',
    'This one moved no money and saved nothing here.',
    `Wait a minute and load the page again. If it looks the same, choose ${earlier?.button ?? 'what was decided then'}. No money moves twice.`,
    `In the ledger: ${moved.map(journalKindWords).join('; ')}.`,
  ].join(' ')
}
