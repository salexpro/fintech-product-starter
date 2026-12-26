import { eq } from 'drizzle-orm'
import { expect } from 'vitest'

import type { BusinessDetailsInput } from '~domain/business/details'
import type { BusinessView, KybApplicationDetail } from '~server/business/view'
import { kybApplications } from '~server/db/schema'
import { mockSettleSeconds } from '~server/providers/mock'
import type { TestDb } from '~test/setup/test-db'

import type { Caller, OnboardingHarness } from './onboarding'

// Business onboarding on the harness of the identity checks: the real
// routes, outbox and sweepers, on a clock the test moves.

const holding = {
  control: null,
  isSeniorManager: false,
  politicallyExposed: false,
  throughCompany: false,
} as const

/** A director who owns most of it, and one more owner. Nothing to flag. */
export const DETAILS = {
  company: 'example_bakery',
  applicant: {
    country: 'PT',
    authority: 'director',
    shareBps: 6_000,
    ...holding,
  },
  people: [
    { person: 'marta_sol', isDirector: false, shareBps: 4_000, ...holding },
  ],
} as const satisfies BusinessDetailsInput

/** The same business, with someone else as the second owner. */
export const detailsWith = (
  person: BusinessDetailsInput['people'][number]['person']
): BusinessDetailsInput => ({
  ...DETAILS,
  people: [{ ...DETAILS.people[0], person }],
})

export function businessSteps(t: TestDb, h: OnboardingHarness) {
  const steps = {
    async view(caller: Caller): Promise<BusinessView> {
      const response = await h.call('getBusiness', caller)
      expect(response.status).toBe(200)
      return (await response.json()) as BusinessView
    },

    submit: (
      caller: Caller,
      details: BusinessDetailsInput = DETAILS,
      key?: string
    ) => h.call('submitBusiness', caller, { body: details, key }),

    /** Sends an application and waits until a reviewer has it. */
    async toReview(
      caller: Caller,
      details: BusinessDetailsInput = DETAILS
    ): Promise<{ id: string; version: number }> {
      const response = await steps.submit(caller, details)
      expect(response.status).toBe(200)
      const { applicationId } = (await response.json()) as {
        applicationId: string
      }
      const limit = Math.max(60, mockSettleSeconds() * 3)
      for (let waited = 0; waited <= limit; waited += 5) {
        await h.work()
        const row = await steps.row(applicationId)
        if (row.state === 'in_review') return row
        h.advance(5)
      }
      throw new Error('The application did not reach a reviewer')
    },

    async row(id: string) {
      const [row] = await t.db
        .select()
        .from(kybApplications)
        .where(eq(kybApplications.id, id))
      return row
    },

    async detail(
      staff: Caller,
      applicationId: string
    ): Promise<KybApplicationDetail> {
      const response = await h.call('getKybApplication', staff, {
        params: { applicationId },
      })
      expect(response.status).toBe(200)
      return (await response.json()) as KybApplicationDetail
    },

    /** A decision on the application as it is now, unless told otherwise. */
    async decide(
      staff: Caller,
      applicationId: string,
      body: Record<string, unknown>
    ): Promise<Response> {
      return h.call('decideKybApplication', staff, {
        params: { applicationId },
        body: {
          expectedVersion: (await steps.row(applicationId))?.version ?? 1,
          ...body,
        },
      })
    },
  }
  return steps
}
export type BusinessSteps = ReturnType<typeof businessSteps>
