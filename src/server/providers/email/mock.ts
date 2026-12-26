import 'server-only'

import { mockStore, type MockStoreOptions } from '../mock'
import type { EmailMessage, EmailPort } from './port'

/** What the mock keeps of a mail. */
export type MockMail = Omit<EmailMessage, 'id'>

/** The mail the mock was given, for a developer and for the tests. */
export interface MailSandbox {
  /** The newest mail to an address, or null. */
  latestTo(address: string): Promise<MockMail | null>
  all(): Promise<MockMail[]>
}

/**
 * A post office nobody collects from: it takes every mail and keeps it, with
 * the links in it. `pnpm mail:last` prints the newest one.
 */
export function createMockEmail(
  options: MockStoreOptions = {}
): EmailPort & { sandbox: MailSandbox } {
  const taken = mockStore<MockMail>('email', options)
  const newestFirst = async () =>
    (await taken.list()).sort(
      (a, b) => Number(b.createdAt) - Number(a.createdAt)
    )
  return {
    async send({ id, ...mail }) {
      await taken.create({
        reference: `mock_mail_${id}`,
        idempotencyKey: id,
        data: mail,
      })
    },
    sandbox: {
      async latestTo(address) {
        const mails = await newestFirst()
        return mails.find(({ data }) => data.to === address)?.data ?? null
      },
      async all() {
        return (await newestFirst()).map(({ data }) => data)
      },
    },
  }
}
