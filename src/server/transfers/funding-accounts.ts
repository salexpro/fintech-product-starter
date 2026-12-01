import 'server-only'

import { findFundingSource } from '~domain/transfers/funding-sources'

/**
 * The made-up account number behind each demo funding source. A real
 * integration keeps the account the customer linked at the provider,
 * and hands screening that account number, never the app's own id for
 * the link. The numbers belong to no bank. They stay on the server:
 * a customer sees only the last four digits (FundingSource).
 */
const ACCOUNT_NUMBERS: Readonly<Record<string, string>> = {
  fs_demo_checking: '4400004821',
  fs_demo_savings: '4400009073',
}

/** The account number of a funding source, for the provider and screening. */
export function fundingAccountNumber(fundingSourceId: string): string {
  const number = findFundingSource(fundingSourceId)
    ? ACCOUNT_NUMBERS[fundingSourceId]
    : undefined
  if (number === undefined) {
    throw new Error(`There is no funding source ${fundingSourceId}`)
  }
  return number
}
