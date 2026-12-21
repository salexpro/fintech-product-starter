import 'server-only'

import { MOCK_ADAPTER } from '../kinds'
import { defineProvider } from '../registry'
import { createMockStatements, type MockStatements } from './mock'
import type { StatementsPort } from './port'

export * from './port'
export { statementOutcomes, type MockStatements } from './mock'

// One mock for the port and for its sandbox. Built on first use.
let mock: MockStatements | undefined
const theMock = () => (mock ??= createMockStatements())

/**
 * The bank's statements. `STATEMENTS_PROVIDER` picks the adapter, and
 * the mock is the default (docs/providers/statements.md).
 */
export const statementsProvider = defineProvider<'statements', StatementsPort>(
  'statements',
  { mock: theMock }
)

/** The sandbox of the mock, or null when another adapter is selected. */
export function statementSandbox(
  selected: string = statementsProvider.selected()
): MockStatements['sandbox'] | null {
  return selected === MOCK_ADAPTER ? theMock().sandbox : null
}
