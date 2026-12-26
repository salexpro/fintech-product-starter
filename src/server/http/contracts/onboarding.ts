import 'server-only'

import { z } from 'zod'

import {
  EMPLOYMENT_STATUSES,
  EXPECTED_ACTIVITY,
  INFO_REQUESTS,
  onboardingAnswersSchema,
  onboardingDraftSchema,
  RESIDENCE_COUNTRIES,
  SOURCES_OF_FUNDS,
} from '~domain/onboarding/answers'
import {
  APPLICATION_STATES,
  CUSTOMER_DECLINE_REASONS,
  DECLINE_REASON_CODES,
} from '~domain/onboarding/application'
import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import { ONBOARDING_ERROR_CODES } from '~domain/onboarding/errors'
import { KYC_GATE_REASONS, KYC_OPS_ACTIONS } from '~domain/onboarding/ops-gate'
import { SANDBOX_CHECK_OUTCOME_CODES } from '~domain/onboarding/sandbox'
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

// Onboarding: the customer's application to have their identity
// verified, the mock provider's sandbox check, and the routes staff
// use to decide an application the provider passed to them.

const answersInputSchema = onboardingAnswersSchema.meta({
  id: 'OnboardingAnswersInput',
  description:
    'What the person answers. Every answer is a choice from a fixed list. `expectedActivity` is asked only when a check wants it.',
})

const draftInputSchema = onboardingDraftSchema.meta({
  id: 'OnboardingDraftInput',
  description:
    'What the person has answered so far. A draft may be partial: an answer left out or null is a question not answered yet. After the application was sent, every answer of the first form is needed.',
})

const answersSchema = z
  .object({
    residenceCountry: z.enum(RESIDENCE_COUNTRIES).nullable(),
    employmentStatus: z.enum(EMPLOYMENT_STATUSES).nullable(),
    sourceOfFunds: z.enum(SOURCES_OF_FUNDS).nullable(),
    politicallyExposed: z.boolean().nullable(),
    expectedActivity: z.enum(EXPECTED_ACTIVITY).nullable(),
  })
  .meta({
    id: 'OnboardingAnswers',
    description:
      'The answers on file. Null for a question a draft has not answered yet. An application that was sent has every answer but `expectedActivity`, which a check may ask for.',
  })

const applicationStateSchema = z.enum(APPLICATION_STATES).meta({
  id: 'KycApplicationState',
  description:
    'Where an application is in its flow. A person is shown the shorter `status` worked out from it.',
})

const infoRequestSchema = z.enum(INFO_REQUESTS).meta({
  id: 'KycInfoRequest',
  description: 'The one more answer a check asked for.',
})

const timestampSchema = z.iso.datetime()

const customerApplicationSchema = z
  .object({
    id: z.uuid(),
    state: applicationStateSchema,
    answers: answersSchema,
    requestedInfo: infoRequestSchema.nullable(),
    checkUrl: z.string().nullable().meta({
      description:
        'Where the person finishes the identity check, while it waits for them. A path in this app with the mock provider.',
    }),
    declineReason: z.enum(CUSTOMER_DECLINE_REASONS).nullable().meta({
      description:
        'Why the application was declined, when it is a reason the person may be told. Null otherwise, also for a decline whose reason stays inside.',
    }),
    submittedAt: timestampSchema.nullable(),
    decidedAt: timestampSchema.nullable(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .meta({ id: 'OnboardingApplication' })

const onboardingSchema = z
  .object({
    status: z.enum(ONBOARDING_STATUSES).meta({
      id: 'OnboardingStatus',
      description:
        'Where the person stands, in one of nine words: what is going on, and whether the next step is theirs.',
    }),
    application: customerApplicationSchema.nullable().meta({
      description: 'The latest application, or null before the first one.',
    }),
    timeline: z.array(timelineEntrySchema).meta({
      description: 'What happened to the latest application, oldest first.',
    }),
  })
  .meta({ id: 'Onboarding' })

const writeProblems: RouteProblem[] = [
  customerRequiredProblem,
  {
    status: 409,
    code: CUSTOMER_ERROR_CODES.is_business,
    description:
      'The caller is a business, which is verified by its business application.',
  },
  {
    status: 409,
    code: ONBOARDING_ERROR_CODES.already_verified,
    description: 'The identity of the caller is verified already.',
  },
  {
    status: 409,
    code: ONBOARDING_ERROR_CODES.locked,
    description:
      'The application is with the provider or a reviewer, and cannot change until it comes back.',
  },
  {
    status: 409,
    code: ONBOARDING_ERROR_CODES.closed,
    description:
      'The last application was declined for good, so no new one is taken.',
  },
]

export const getOnboardingContract = defineContract({
  operationId: 'getOnboarding',
  method: 'GET',
  path: '/api/v1/onboarding',
  summary: 'Where the caller stands with identity verification',
  description:
    'The status the person is shown, their latest application and its timeline. A verified customer is `approved`, with or without an application. While the provider, the background work or a reviewer has the next step, ask again: the status changes by itself. Ask often just after the last step of the timeline and less often the longer nothing happens.',
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: { description: 'Where the caller stands.', body: onboardingSchema },
  },
  problems: [customerRequiredProblem],
})

export const saveOnboardingDraftContract = defineContract({
  operationId: 'saveOnboardingDraft',
  method: 'PUT',
  path: '/api/v1/onboarding/draft',
  summary: 'Start an application, or change its answers, without sending',
  description:
    'Starts an application when there is none open and one may be started, or saves the answers of the open one. The answers can change while the application is a draft, and after a check asked for one more thing. A draft may be saved in part. After a check asked for one more thing, every answer of the first form is needed. Nothing is sent to the provider.',
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: { body: draftInputSchema },
  responses: {
    200: {
      description: 'The answers are saved. Where the caller stands now.',
      body: onboardingSchema,
    },
  },
  problems: writeProblems,
})

export const submitOnboardingContract = defineContract({
  operationId: 'submitOnboarding',
  method: 'POST',
  path: '/api/v1/onboarding/submit',
  summary: 'Send the answers for an identity check',
  description:
    'Saves the answers on the open application, or on a new one, and sends it. The answer is `being_checked`: the check is opened in the background, and the result comes later. After a check asked for one more thing, the answers must hold it.',
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'kyc_application',
  rateLimit: { limit: 20, windowSeconds: 60 },
  request: { body: answersInputSchema },
  responses: {
    200: {
      description: 'Sent. Where the caller stands now.',
      body: onboardingSchema,
    },
  },
  problems: [
    ...writeProblems,
    {
      status: 422,
      code: ONBOARDING_ERROR_CODES.info_missing,
      description:
        'The check asked for one more answer and the request does not hold it. `errors` names the field.',
    },
  ],
})

const sandboxCheckSchema = z
  .object({
    reference: z.string(),
    phase: z.enum(['open', 'picked', 'expired']).meta({
      description:
        '`open` takes a pick, `picked` has one, `expired` ran out of time.',
    }),
    outcome: z.enum(SANDBOX_CHECK_OUTCOME_CODES).nullable(),
    resultAt: timestampSchema.nullable().meta({
      description: 'When the provider has the result of the pick ready.',
    }),
    expiresAt: timestampSchema,
  })
  .meta({ id: 'SandboxCheck' })

export const chooseSandboxOutcomeContract = defineContract({
  operationId: 'chooseSandboxOutcome',
  method: 'POST',
  path: '/api/v1/onboarding/sandbox/{reference}',
  summary: 'Pick the outcome of a sandbox identity check',
  description:
    "Only with the mock provider. Its identity check reads no document: the person picks how it ends instead, so every path can be tried without a real identity. The first pick stands, and the provider has the result a few seconds later. With a real provider the check is on the provider's side and this answers 404.",
  tag: 'Onboarding',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 60 },
  request: {
    params: z.object({
      reference: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9_-]+$/),
    }),
    body: z.object({ outcome: z.enum(SANDBOX_CHECK_OUTCOME_CODES) }),
  },
  responses: {
    200: { description: 'The pick is kept.', body: sandboxCheckSchema },
  },
  problems: [
    customerRequiredProblem,
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description:
        'There is no sandbox check of the caller with this reference, or the provider is not the mock.',
    },
    {
      status: 409,
      code: ONBOARDING_ERROR_CODES.check_not_open,
      description: 'The check has a pick already, or has run out of time.',
    },
  ],
})

/** What the list can be narrowed to: one state, or every application. */
export const KYC_LIST_FILTERS = [...APPLICATION_STATES, 'all'] as const
export type KycListFilter = (typeof KYC_LIST_FILTERS)[number]

const { actions: kycActionsSchema } = actionGateSchemas({
  name: 'KycApplication',
  record: 'the application',
  actions: KYC_OPS_ACTIONS,
  reasons: KYC_GATE_REASONS,
})

const staffApplicationSchema = z
  .object({
    id: z.uuid(),
    customerId: z.uuid(),
    userId: z.string(),
    applicant: z
      .object({ name: z.string().nullable(), email: z.string().nullable() })
      .meta({
        description:
          'The person who applied, as they signed in. Null where the sign-in provider no longer knows them.',
      }),
    state: applicationStateSchema,
    version: versionSchema,
    answers: answersSchema,
    requestedInfo: infoRequestSchema.nullable(),
    outcomeReason: z.string().nullable().meta({
      description:
        'Why the application ended as it did, as a reason code. Never shown to the customer as it is.',
    }),
    retryAllowed: z.boolean().meta({
      description: 'After a decline: whether a new application may follow.',
    }),
    providerReference: z.string().nullable(),
    submissions: z.int().min(0),
    submittedAt: timestampSchema.nullable(),
    decidedAt: timestampSchema.nullable(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .meta({ id: 'KycApplication' })

const staffTimelineSchema = z.array(
  z
    .object({
      id: z.string(),
      from: z.string().nullable(),
      to: z.string(),
      reason: z.string().nullable(),
      providerReason: z.string().nullable().meta({
        description:
          "What the provider said, in its own words, when it was not a code the product knows. The move's `reason` is then a code of the product's. For staff only: the customer is never shown it.",
      }),
      actor: z.object({
        type: z.string(),
        id: z.string().nullable(),
        name: z.string().nullable().meta({
          description: 'The name of the person who made the move, if known.',
        }),
      }),
      at: timestampSchema,
    })
    .meta({ id: 'KycApplicationMove' })
)

const applicationDetailSchema = z
  .object({
    application: staffApplicationSchema,
    timeline: staffTimelineSchema.meta({
      description:
        'Every move, oldest first, with its reason code and who made it.',
    }),
    actions: kycActionsSchema.meta({
      description:
        'For approve and reject, whether the caller may take it now, and if not, why.',
    }),
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        "The application's audit rows, oldest first. Null for a caller whose roles do not read the audit log.",
    }),
  })
  .meta({ id: 'KycApplicationDetail' })

const applicationNotFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: 'There is no application with this id.',
}

export const listKycReviewQueueContract = defineContract({
  operationId: 'listKycReviewQueue',
  method: 'GET',
  path: '/api/ops/v1/kyc/applications',
  summary: 'Identity applications, a page at a time',
  description:
    'By default the applications the provider could not decide, the longest waiting first. Narrowed to another state, or to `all`, the newest application comes first. Pass `nextCursor` back as `cursor` for the next page. Your own application is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:kyc:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {
    query: z.object({
      state: z.enum(KYC_LIST_FILTERS).optional().meta({
        description:
          'Which applications: `in_review` (the default), one other state, or `all`.',
      }),
      id: z.uuid().optional().meta({
        description:
          'One application, by its exact id. The state filter still applies.',
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description:
          'The `nextCursor` of the page before, for the same filters.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Applications per page, 100 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of applications.',
      body: z.object({
        applications: z.array(staffApplicationSchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getKycApplicationContract = defineContract({
  operationId: 'getKycApplication',
  method: 'GET',
  path: '/api/ops/v1/kyc/applications/{applicationId}',
  summary: 'One identity application, with every move it made',
  description:
    'The application, its moves and, for approve and reject, whether the caller may take them now. Your own application answers 404, as one that does not exist.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:kyc:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params: z.object({ applicationId: z.uuid() }) },
  responses: {
    200: {
      description: 'The application and its moves.',
      body: applicationDetailSchema,
    },
  },
  problems: [applicationNotFound],
})

export const decideKycApplicationContract = defineContract({
  operationId: 'decideKycApplication',
  method: 'POST',
  path: '/api/ops/v1/kyc/applications/{applicationId}/decision',
  summary: 'Approve or reject an application that waits for a reviewer',
  description:
    'Approving verifies the customer at once. Rejecting takes a reason from a fixed list, and the reason decides whether a new application may follow. A reviewer cannot decide their own application.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:kyc:decide',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: z.object({ applicationId: z.uuid() }),
    body: z.discriminatedUnion('decision', [
      z.object({
        decision: z.literal('approve'),
        expectedVersion: expectedVersionSchema,
      }),
      z.object({
        decision: z.literal('reject'),
        reason: z.enum(DECLINE_REASON_CODES).meta({
          id: 'KycDeclineReason',
          description:
            'Why the application is rejected. Some reasons let the person apply again, and some are never shown to them.',
        }),
        expectedVersion: expectedVersionSchema,
      }),
    ]),
  },
  responses: {
    200: {
      description: 'Decided. The application and its moves.',
      body: applicationDetailSchema,
    },
  },
  problems: [
    applicationNotFound,
    staleRecordProblem,
    {
      status: 409,
      code: ONBOARDING_ERROR_CODES.not_in_review,
      description: 'The application is not waiting for a reviewer.',
    },
  ],
})
