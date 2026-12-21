import 'server-only'

import {
  sandboxCompany,
  sandboxCompanyIdOf,
  sandboxPerson,
  sandboxPersonIdOf,
  type SandboxFinding,
} from '~domain/business/sandbox'
import type { Json } from '~domain/shared/json'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettlementAt, mockStore, type MockStoreOptions } from '../mock'
import type { KybPort } from './port'

/**
 * The mock provider of business checks. It looks a company and its
 * people up in the made-up register (src/domain/business/sandbox.ts)
 * and reports what the register says. Anyone who is not in it is clear.
 * The answer is ready MOCK_SETTLE_SECONDS after the case was opened.
 *
 * It keeps ids and findings, and never a name. See docs/providers/kyb.md.
 */

/** What the mock remembers about one case. Plain JSON. */
interface MockKybCase {
  [key: string]: Json
  applicationId: string
  openedAt: string
  company: { outcome: string; reason: string | null }
  parties: { partyId: string; outcome: string; reason: string | null }[]
}

const CLEAR: SandboxFinding = { outcome: 'clear', reason: null }

const plain = ({ outcome, reason }: SandboxFinding) => ({ outcome, reason })

export function createMockKyb(options: MockStoreOptions = {}): KybPort {
  const cases = mockStore<MockKybCase>('kyb', options)

  return {
    async openCase(input) {
      const companyId = sandboxCompanyIdOf(input.company.registrationNumber)
      const company = companyId ? sandboxCompany(companyId) : null
      const record = await cases.create({
        reference: `mock_kyb_${crypto.randomUUID()}`,
        idempotencyKey: input.key,
        data: {
          applicationId: input.applicationId,
          openedAt: input.now.toISOString(),
          company: plain(company?.finding ?? CLEAR),
          parties: input.parties.map(({ partyId, name }) => {
            const personId = sandboxPersonIdOf(name)
            const finding = personId ? sandboxPerson(personId).finding : CLEAR
            return { partyId, ...plain(finding) }
          }),
        },
      })
      // The case was taken and the answer was lost on the way, as in a
      // real outage. The next try, under the same key, gets it back.
      if (company?.outage && !record.replayed) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.unavailable,
          retryable: true,
          provider: 'kyb',
          message: 'The mock business checks are down for this first call',
        })
      }
      return { reference: record.reference }
    },

    async getCase(reference, now) {
      const record = await cases.get(reference)
      if (!record) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'kyb',
          message: `The mock has no case with the reference ${reference}`,
        })
      }
      const { openedAt, company, parties } = record.data
      if (!mockSettlementAt(new Date(openedAt), now).settled) {
        return { status: 'pending' }
      }
      return {
        status: 'done',
        company: company as SandboxFinding,
        parties: parties.map(({ partyId, ...finding }) => ({
          partyId,
          finding: finding as SandboxFinding,
        })),
      }
    },
  }
}
