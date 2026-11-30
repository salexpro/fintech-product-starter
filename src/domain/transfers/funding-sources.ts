/**
 * A funding source: a bank account of the customer's that is linked to
 * the platform. A deposit comes from one, and a bank withdrawal goes
 * to one.
 *
 * Linking a real account is a flow of its own, with a provider that
 * proves the customer owns it. The demo has no such flow. It offers
 * every customer the same two made-up accounts as a fixed list, and a
 * transfer names one of them by id. There is no free-text account
 * number anywhere, so nothing a customer types can send money to an
 * account that was never checked.
 */
export interface FundingSource {
  /** Stable. A transfer stores it. */
  id: string
  /** What the customer calls it. */
  label: string
  /** The made-up bank it is held at. */
  bankName: string
  /** The last four digits, the only part of the number that is shown. */
  accountEnding: string
}

export const FUNDING_SOURCES: readonly FundingSource[] = [
  {
    id: 'fs_demo_checking',
    label: 'Everyday checking',
    bankName: 'Example Bank',
    accountEnding: '4821',
  },
  {
    id: 'fs_demo_savings',
    label: 'Savings',
    bankName: 'Sample Credit Union',
    accountEnding: '9073',
  },
]

/** The funding source with this id, or null. */
export function findFundingSource(id: string): FundingSource | null {
  return FUNDING_SOURCES.find((source) => source.id === id) ?? null
}

/** One line for a list or a select: the label, the bank and the ending. */
export function describeFundingSource(source: FundingSource): string {
  return `${source.label}, ${source.bankName}, ending ${source.accountEnding}`
}
