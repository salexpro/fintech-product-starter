import 'server-only'

import { MOCK_ADAPTER } from '../kinds'
import { defineProvider } from '../registry'
import { createMockEmail, type MailSandbox } from './mock'
import type { EmailPort } from './port'

export * from './port'
export type { MailSandbox, MockMail } from './mock'

// One mock for the port and for its sandbox. Built on first use.
let mock: ReturnType<typeof createMockEmail> | undefined
const theMock = () => (mock ??= createMockEmail())

/**
 * Mail to the people who have an account. `EMAIL_PROVIDER` picks the
 * adapter, and the mock is the default (docs/providers/email.md).
 */
export const emailProvider = defineProvider<'email', EmailPort>('email', {
  mock: theMock,
})

/** The mail the mock keeps, or null when another adapter is selected. */
export function mailSandbox(
  selected: string = emailProvider.selected()
): MailSandbox | null {
  return selected === MOCK_ADAPTER ? theMock().sandbox : null
}
