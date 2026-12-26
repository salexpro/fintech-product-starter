import 'server-only'

import { z } from 'zod'

import {
  BUSINESS_APPLICATION_STATES,
  CUSTOMER_KYB_REJECT_REASONS,
  EXPIRY_REASONS,
  KYB_APPROVE_REASON_CODES,
  KYB_CHANGE_REQUEST_CODES,
  KYB_REJECT_REASON_CODES,
} from '~domain/business/application'
import {
  AUTHORITIES,
  BUSINESS_ACTIVITIES,
  businessDetailsSchema,
  businessDraftSchema,
  CONTROL_TYPES,
  LEGAL_FORMS,
  NO_OWNER_REASONS,
} from '~domain/business/details'
import { BUSINESS_ERROR_CODES } from '~domain/business/errors'
import { KYB_GATE_REASONS, KYB_OPS_ACTIONS } from '~domain/business/ops-gate'
import { PARTY_FIELDS, REVIEW_FLAG_CODES } from '~domain/business/parties'
import {
  CHECK_OUTCOMES,
  SANDBOX_COMPANY_IDS,
  SANDBOX_PERSON_IDS,
} from '~domain/business/sandbox'
import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import { RESIDENCE_COUNTRIES } from '~domain/onboarding/answers'
import { ONBOARDING_STATUSES } from '~domain/onboarding/status'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  auditTrailSchema,
  customerRequiredProblem,
  expectedVersionSchema,
  pageLimit,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// Business onboarding: the customer's application to have a business
// verified, and the routes staff use to decide it. The writes answer
// with ids and states only, because the idempotency record keeps the
// answer for a day and must not hold a name.

const timestampSchema = z.iso.datetime()

const stateSchema = z.enum(BUSINESS_APPLICATION_STATES).meta({
  id: 'KybApplicationState',
  description:
    'Where a business application is in its flow. The applicant is shown the shorter `status` worked out from it.',
})

const statusSchema = z.enum(ONBOARDING_STATUSES).meta({
  id: 'BusinessStatus',
  description:
    'Where the business stands, in the nine words onboarding uses: what is going on, and whether the next step belongs to the applicant.',
})

const companySchema = z.object({
  legalName: z.string(),
  legalForm: z.enum(LEGAL_FORMS),
  registrationNumber: z.string(),
  country: z.enum(RESIDENCE_COUNTRIES),
  registeredAddress: z.string(),
  activity: z.enum(BUSINESS_ACTIVITIES),
})

const personShape = {
  name: z.string(),
  country: z.enum(RESIDENCE_COUNTRIES),
  shareBps: z.int().min(0).max(10_000).meta({
    description: 'The share they hold, in hundredths of a percent.',
  }),
  control: z.enum(CONTROL_TYPES).nullable().meta({
    description: 'How they control the business other than by a share.',
  }),
  isDirector: z.boolean(),
  isSeniorManager: z.boolean(),
  isApplicant: z.boolean(),
  authority: z.enum(AUTHORITIES).nullable().meta({
    description: 'Why the applicant may act for the business.',
  }),
  politicallyExposed: z.boolean(),
  throughCompany: z.boolean().meta({
    description: 'Whether the share is held through another company.',
  }),
}

export const businessSchema = z
  .object({
    open: z.boolean().meta({
      description:
        'Whether this customer may apply as a business. False for one who applied, or was verified, as a person.',
    }),
    status: statusSchema,
    ownerThresholdBps: z.int().meta({
      description:
        'The share at which a person counts as an owner, in hundredths of a percent.',
    }),
    application: z
      .object({
        id: z.uuid(),
        state: stateSchema,
        company: companySchema
          .extend({ pick: z.enum(SANDBOX_COMPANY_IDS).nullable() })
          .nullable(),
        people: z.array(
          z.object({
            ...personShape,
            pick: z.enum(SANDBOX_PERSON_IDS).nullable(),
          })
        ),
        noOwnerReason: z.enum(NO_OWNER_REASONS).nullable(),
        requestedChange: z.enum(KYB_CHANGE_REQUEST_CODES).nullable().meta({
          description:
            'The part a reviewer asks to change, while it waits for that.',
        }),
        declineReason: z.enum(CUSTOMER_KYB_REJECT_REASONS).nullable().meta({
          description:
            'Why it was declined, when it is a reason the applicant may be told.',
        }),
        expiryReason: z.enum(EXPIRY_REASONS).nullable().meta({
          description:
            'Why it was closed without a decision, as far as the applicant is told.',
        }),
        submittedAt: timestampSchema.nullable(),
        decidedAt: timestampSchema.nullable(),
      })
      .nullable()
      .meta({
        description:
          'The latest application, or null before the first one. `pick` is the entry of the made-up register a company or a person came from. What a check found is never here.',
      }),
    timeline: z.array(timelineEntrySchema),
  })
  .meta({ id: 'Business' })

const writtenSchema = z
  .object({ applicationId: z.uuid(), status: statusSchema })
  .meta({
    id: 'BusinessWritten',
    description:
      'The application and where it stands. Read the business again for the rest.',
  })

const writeProblems: RouteProblem[] = [
  customerRequiredProblem,
  {
    status: 409,
    code: CUSTOMER_ERROR_CODES.is_person,
    description:
      'The caller applied, or was verified, as a person. A business needs a sign-in of its own.',
  },
  {
    status: 409,
    code: BUSINESS_ERROR_CODES.already_verified,
    description: 'The business is verified already.',
  },
  {
    status: 409,
    code: BUSINESS_ERROR_CODES.locked,
    description:
      'The application is being checked or reviewed, and cannot change until it comes back.',
  },
  {
    status: 409,
    code: BUSINESS_ERROR_CODES.closed,
    description:
      'The last application was declined for good, so no new one is taken.',
  },
]

export const getBusinessContract = defineContract({
  operationId: 'getBusiness',
  method: 'GET',
  path: '/api/v1/business',
  summary: 'Where the business of the caller stands',
  description:
    'The status the applicant is shown, the latest application and its timeline. While the checks or a reviewer have the next step, ask again: the status changes by itself.',
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: { description: 'Where the business stands.', body: businessSchema },
  },
  problems: [customerRequiredProblem],
})

export const saveBusinessDraftContract = defineContract({
  operationId: 'saveBusinessDraft',
  method: 'PUT',
  path: '/api/v1/business/draft',
  summary: 'Start a business application, or change it, without sending',
  description:
    'The first draft makes the customer a business, which cannot be undone. A draft may leave parts out, and each part given is whole. After a reviewer asked for a change, every part is needed. Nothing is sent to the provider.',
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    body: businessDraftSchema.meta({ id: 'BusinessDraftInput' }),
  },
  responses: { 200: { description: 'Saved.', body: writtenSchema } },
  problems: writeProblems,
})

export const submitBusinessContract = defineContract({
  operationId: 'submitBusiness',
  method: 'POST',
  path: '/api/v1/business/submit',
  summary: 'Send a business application for checking',
  description:
    'Saves the details on the open application, or on a new one, and sends it. The shares add up to 100% at most. Someone holds the threshold or has control, or a reason says why there is nobody and a senior manager is listed. A member of staff decides every application.',
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'kyb_application',
  rateLimit: { limit: 20, windowSeconds: 60 },
  request: {
    body: businessDetailsSchema.meta({ id: 'BusinessDetailsInput' }),
  },
  responses: { 200: { description: 'Sent.', body: writtenSchema } },
  problems: writeProblems,
})

/** What the list can be narrowed to: one state, or every application. */
export const KYB_LIST_FILTERS = [...BUSINESS_APPLICATION_STATES, 'all'] as const

export const kybApplicationSummarySchema = z
  .object({
    id: z.uuid(),
    customerId: z.uuid(),
    applicant: z.object({
      name: z.string().nullable(),
      email: z.string().nullable(),
    }),
    legalName: z.string().nullable().meta({
      description:
        'As last sent. Null before the first sending, and after a purge.',
    }),
    country: z.enum(RESIDENCE_COUNTRIES).nullable(),
    state: stateSchema,
    version: versionSchema,
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .meta({ id: 'KybApplicationSummary' })

const foundSchema = z.object({
  outcome: z.enum(CHECK_OUTCOMES),
  reason: z.string().nullable().meta({
    description: 'Why, as a reason code. Null when clear.',
  }),
})
const findingSchema = foundSchema
  .nullable()
  .meta({ description: 'What the check found. Null until it has.' })

const { actions: kybActionsSchema } = actionGateSchemas({
  name: 'KybApplication',
  record: 'the application',
  actions: KYB_OPS_ACTIONS,
  reasons: KYB_GATE_REASONS,
})

export const kybApplicationDetailSchema = z
  .object({
    application: kybApplicationSummarySchema
      .extend({
        userId: z.string(),
        company: companySchema.nullable(),
        companyFinding: findingSchema,
        people: z.array(
          z.object({
            id: z.uuid(),
            ...personShape,
            isOwner: z.boolean().meta({
              description:
                'Whether they count as an owner under the threshold it was sent with.',
            }),
            finding: findingSchema,
          })
        ),
        thresholdBps: z.int().nullable(),
        noOwnerReason: z.enum(NO_OWNER_REASONS).nullable(),
        requestedChange: z.enum(KYB_CHANGE_REQUEST_CODES).nullable(),
        decisionReason: z.string().nullable(),
        retryAllowed: z.boolean(),
        providerReference: z.string().nullable(),
        submissions: z.int().min(0),
        submittedAt: timestampSchema.nullable(),
        decidedAt: timestampSchema.nullable(),
        purgedAt: timestampSchema.nullable().meta({
          description: 'When the names were removed.',
        }),
      })
      .meta({ id: 'KybApplication' }),
    flags: z.array(z.enum(REVIEW_FLAG_CODES)).meta({
      description: 'What to look at although no check failed.',
    }),
    replacedCompanies: z
      .array(z.object({ legalName: z.string(), finding: foundSchema }))
      .meta({
        description:
          'Companies an earlier sending of the customer named, in this application or one before it, whose check was not clear.',
      }),
    changes: z
      .object({
        company: z.boolean(),
        people: z.array(
          z.object({
            name: z.string(),
            change: z.enum(['added', 'removed', 'changed']),
            fields: z.array(z.enum(PARTY_FIELDS)).meta({
              description: 'What is different, for someone who stays.',
            }),
          })
        ),
      })
      .nullable()
      .meta({
        description:
          'What differs from the sending before. Null when it was sent once.',
      }),
    approvalNeedsReason: z.boolean().meta({
      description:
        'Whether an approval has to say why, because something was referred or flagged.',
    }),
    timeline: z.array(
      z
        .object({
          id: z.string(),
          from: z.string().nullable(),
          to: z.string(),
          reason: z.string().nullable(),
          actor: z.object({
            type: z.string(),
            id: z.string().nullable(),
            name: z.string().nullable(),
          }),
          at: timestampSchema,
        })
        .meta({ id: 'KybApplicationMove' })
    ),
    actions: kybActionsSchema,
    auditTrail: auditTrailSchema.nullable().meta({
      description: 'Null for a caller whose roles do not read the audit log.',
    }),
  })
  .meta({ id: 'KybApplicationDetail' })

const applicationNotFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: 'There is no application with this id, or it is your own.',
}

export const listKybApplicationsContract = defineContract({
  operationId: 'listKybApplications',
  method: 'GET',
  path: '/api/ops/v1/kyb/applications',
  summary: 'Business applications, a page at a time',
  description:
    'By default the applications in review, the longest waiting first. Narrowed to another state, or to `all`, the newest comes first. Pass `nextCursor` back as `cursor` for the next page. Your own application is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:kyb:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {
    query: z.object({
      state: z.enum(KYB_LIST_FILTERS).optional(),
      id: z.uuid().optional().meta({
        description: 'One application, by its exact id.',
      }),
      cursor: z.string().min(1).max(200).optional(),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Applications per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of applications.',
      body: z.object({
        applications: z.array(kybApplicationSummarySchema),
        nextCursor: z.string().nullable(),
      }),
    },
  },
})

export const getKybApplicationContract = defineContract({
  operationId: 'getKybApplication',
  method: 'GET',
  path: '/api/ops/v1/kyb/applications/{applicationId}',
  summary: 'One business application, with what the checks found',
  description:
    'The company, the people, the findings and flags, what changed since the sending before, every move and, for each decision, whether the caller may take it now. Your own application answers 404.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:kyb:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params: z.object({ applicationId: z.uuid() }) },
  responses: {
    200: {
      description: 'The application.',
      body: kybApplicationDetailSchema,
    },
  },
  problems: [applicationNotFound],
})

export const decideKybApplicationContract = defineContract({
  operationId: 'decideKybApplication',
  method: 'POST',
  path: '/api/ops/v1/kyb/applications/{applicationId}/decision',
  summary: 'Approve a business application, ask for a change or reject it',
  description:
    'Approving verifies the business at once. It is refused while a check failed, and needs a reason when anything was referred or flagged. The reason of a rejection decides whether a new application may follow.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:kyb:decide',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: z.object({ applicationId: z.uuid() }),
    body: z.discriminatedUnion('decision', [
      z.object({
        decision: z.literal('approve'),
        reason: z.enum(KYB_APPROVE_REASON_CODES).optional(),
        expectedVersion: expectedVersionSchema,
      }),
      z.object({
        decision: z.literal('request_changes'),
        reason: z.enum(KYB_CHANGE_REQUEST_CODES),
        expectedVersion: expectedVersionSchema,
      }),
      z.object({
        decision: z.literal('reject'),
        reason: z.enum(KYB_REJECT_REASON_CODES),
        expectedVersion: expectedVersionSchema,
      }),
    ]),
  },
  responses: {
    200: {
      description: 'Decided. Read the application again for the rest.',
      body: z.object({
        id: z.uuid(),
        state: stateSchema,
        version: versionSchema,
      }),
    },
  },
  problems: [
    applicationNotFound,
    staleRecordProblem,
    {
      status: 409,
      code: BUSINESS_ERROR_CODES.not_in_review,
      description: 'The application is not waiting for a reviewer.',
    },
    {
      status: 409,
      code: BUSINESS_ERROR_CODES.check_failed,
      description:
        'A check of the company or of a person failed, so it cannot be approved.',
    },
    {
      status: 422,
      code: BUSINESS_ERROR_CODES.reason_required,
      description:
        'Something was referred or flagged, and the approval gives no reason.',
    },
  ],
})
