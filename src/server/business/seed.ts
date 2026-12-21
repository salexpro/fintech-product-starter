import 'server-only'

import {
  BUSINESS_APPLICATION_AGGREGATE,
  type BusinessApplicationState,
} from '~domain/business/application'
import { MAX_OWNER_THRESHOLD_BPS, toParties } from '~domain/business/parties'
import { sandboxCompany } from '~domain/business/sandbox'
import { becomeBusiness, verifyCustomer } from '~server/customers/changes'
import type { Customer } from '~server/customers/customers'
import type { Tx } from '~server/db/client'
import { kybApplications, kybParties, kybSendings } from '~server/db/schema'
import { recordTransition } from '~server/transitions/record'

import {
  companyColumns,
  latestBusinessApplicationOf,
  moveBusinessApplication,
} from './applications'

/** What Dana Ortiz's approved application says. Nothing in it is flagged. */
const HOLDING = {
  control: null,
  isSeniorManager: false,
  politicallyExposed: false,
  throughCompany: false,
} as const
const PEOPLE = {
  applicant: {
    country: 'PT',
    authority: 'director',
    shareBps: 6_000,
    ...HOLDING,
  },
  people: [
    { person: 'marta_sol', isDirector: false, shareBps: 4_000, ...HOLDING },
  ],
} as const

/**
 * Makes a demo persona the applicant of a business that was approved,
 * as the seed verifies the persona who is a person: the record is
 * written at once, by the system, with no provider and no reviewer. It
 * goes through every state of the machine all the same. A customer who
 * has an application already is left as they are, so the seed can run
 * again.
 */
export async function seedApprovedBusiness(
  tx: Tx,
  input: { customer: Customer; applicantName: string; at: Date }
): Promise<void> {
  const { customer, applicantName, at } = input
  if (await latestBusinessApplicationOf(tx, customer.id)) return
  const actor = { type: 'system' } as const
  await becomeBusiness(tx, { customerId: customer.id, actor })

  let [application] = await tx
    .insert(kybApplications)
    .values({ customerId: customer.id })
    .returning()
  await recordTransition(tx, {
    aggregateType: BUSINESS_APPLICATION_AGGREGATE,
    aggregateId: application.id,
    from: null,
    to: application.state,
    actor,
  })
  await tx.insert(kybSendings).values({
    applicationId: application.id,
    submission: 1,
    ...companyColumns(sandboxCompany('example_bakery')),
    thresholdBps: MAX_OWNER_THRESHOLD_BPS,
    companyOutcome: 'clear',
  })
  await tx.insert(kybParties).values(
    toParties({ ...PEOPLE, people: [...PEOPLE.people] }, applicantName).map(
      (party) => ({
        ...party,
        applicationId: application.id,
        submission: 1,
        outcome: 'clear' as const,
      })
    )
  )
  const moves: [BusinessApplicationState, object][] = [
    [
      'submitted',
      {
        submissions: 1,
        submittedAt: at,
      },
    ],
    ['checking', {}],
    ['in_review', {}],
    ['approved', { decidedAt: at }],
  ]
  for (const [to, changes] of moves) {
    application = await moveBusinessApplication(tx, application, {
      to,
      changes,
      actor,
    })
  }
  await verifyCustomer(tx, { customerId: customer.id, actor, at })
}
