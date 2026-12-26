import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  SANDBOX_COMPANY_IDS,
  SANDBOX_PERSON_IDS,
  sandboxCompany,
  sandboxPerson,
  type SandboxCompanyId,
} from '~domain/business/sandbox'
import { mockProviderRecords } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { mockSettleSeconds } from '../mock'
import { createMockKyb } from './mock'
import type { KybCaseInput, KybPort } from './port'

let t: TestDb
let mock: KybPort

beforeAll(async () => {
  t = await createTestDb()
  mock = createMockKyb({ db: () => t.db })
})
afterAll(() => t.close())

const now = new Date('2026-03-02T09:00:00.000Z')
const later = new Date(now.getTime() + mockSettleSeconds() * 1000)

const caseFor = (
  company: SandboxCompanyId,
  key = `kyb-case:${crypto.randomUUID()}:1`
): KybCaseInput => ({
  key,
  applicationId: crypto.randomUUID(),
  company: sandboxCompany(company),
  parties: [
    ...SANDBOX_PERSON_IDS.map((id) => ({
      partyId: id,
      name: sandboxPerson(id).name,
      country: sandboxPerson(id).country,
      shareBps: 1_000,
      control: null,
      isApplicant: false,
    })),
    {
      partyId: 'applicant',
      name: 'Visitor 4821',
      country: 'PT',
      shareBps: 0,
      control: null,
      isApplicant: true,
    },
  ],
  now,
})

describe('the mock business checks', () => {
  it.each(SANDBOX_COMPANY_IDS.filter((id) => id !== 'example_outage'))(
    'report on %s and everyone with it as the register says, once the time is up',
    async (company) => {
      const { reference } = await mock.openCase(caseFor(company))
      if (mockSettleSeconds() > 0) {
        expect(await mock.getCase(reference, now)).toEqual({
          status: 'pending',
        })
      }
      expect(await mock.getCase(reference, later)).toEqual({
        status: 'done',
        company: sandboxCompany(company).finding,
        parties: [
          ...SANDBOX_PERSON_IDS.map((id) => ({
            partyId: id,
            finding: sandboxPerson(id).finding,
          })),
          // Someone who is not in the register
          { partyId: 'applicant', finding: { outcome: 'clear', reason: null } },
        ],
      })
    }
  )

  it('open one case for one key', async () => {
    const input = caseFor('example_bakery')
    const first = await mock.openCase(input)
    expect(await mock.openCase(input)).toEqual(first)
  })

  it('are down for the first call about one company, and answer the second under the same key', async () => {
    const input = caseFor('example_outage')
    await expect(mock.openCase(input)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    })
    const { reference } = await mock.openCase(input)
    expect(await mock.getCase(reference, later)).toMatchObject({
      status: 'done',
      company: { outcome: 'clear' },
    })
  })

  it('refuse a reference they do not know, for good', async () => {
    await expect(mock.getCase('mock_kyb_nothing', now)).rejects.toMatchObject({
      retryable: false,
    })
  })

  it('remember no name', async () => {
    const input = caseFor('example_freight')
    await mock.openCase(input)
    const [row] = await t.db
      .select()
      .from(mockProviderRecords)
      .where(eq(mockProviderRecords.idempotencyKey, input.key))
    expect(row.data).toMatchObject({ applicationId: input.applicationId })
    for (const name of [
      input.company.legalName,
      input.company.registeredAddress,
      ...input.parties.map((party) => party.name),
    ]) {
      expect(JSON.stringify(row.data)).not.toContain(name)
    }
  })
})
