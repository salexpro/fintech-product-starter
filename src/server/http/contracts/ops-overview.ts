import 'server-only'

import { z } from 'zod'

import { IMPORT_PROBLEMS } from '~domain/reconciliation/statement'

import { defineContract } from '../contract'

// The home of the ops console: how much waits for a person in each
// area, and whether the emergency stop is on. Each count is there only
// for a caller whose roles read its area.

const timestampSchema = z.iso.datetime()

const countSchema = z.int().min(0)

const opsOverviewSchema = z
  .object({
    identityReviews: z
      .object({
        waiting: countSchema.meta({
          description:
            'Identity applications in review, without your own: the length of the queue.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'Since when the one that has waited longest has been in review. Null when none waits.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:kyc:read`.' }),
    businessReviews: z
      .object({
        waiting: countSchema.meta({
          description: 'Business applications in review, without your own.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'Since when the one that has waited longest has been in review. Null when none waits.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:kyb:read`.' }),
    holds: z
      .object({
        open: countSchema.meta({
          description:
            'Screening holds that wait for a decision, without those about your own account.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest open hold was opened. Null when none is open.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:holds:read`.' }),
    travelRuleReviews: z
      .object({
        waiting: countSchema.meta({
          description:
            'Travel Rule records in review, without those about your own account.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'Since when the one that has waited longest has been in review. Null when none waits.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:travel-rule:read`.' }),
    approvals: z
      .object({
        waiting: countSchema.meta({
          description:
            'Requests that wait for a second person, without those about your own account.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest of those was made. Null when none waits.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:approvals:read`.' }),
    transfers: z
      .object({
        parked: countSchema.meta({
          description:
            'Transfers parked for a person to resolve, without those about your own account. Background work leaves them alone.',
        }),
        oldestParkedAt: timestampSchema.nullable().meta({
          description:
            'Since when the oldest of those has waited. Null when none is parked.',
        }),
        otherStuck: countSchema.meta({
          description:
            'The other transfers the status sweeper counts as stuck, without those about your own account: held back by a dead event, or with an answer that cannot be read.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:transfers:read`.' }),
    outbox: z
      .object({
        dead: countSchema.meta({
          description:
            'Events that used their last attempt, without those of your own records. Each holds back the later events of its record until it is requeued.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:outbox:read`.' }),
    orders: z
      .object({
        stuck: countSchema.meta({
          description:
            'Orders the sweeper leaves for a person, as it counts them on every run.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:orders:read`.' }),
    conversions: z
      .object({
        stuck: countSchema.meta({
          description:
            'Conversions the sweeper leaves for a person, as it counts them on every run.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:orders:read`.' }),
    reconciliation: z
      .object({
        openBreaks: countSchema.meta({
          description:
            'Differences with the bank that are open, without those about your own account.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest of those was opened. Null when none is open.',
        }),
        importProblem: z.enum(IMPORT_PROBLEMS).nullable().meta({
          description:
            '`refused` when a statement did not pass its checks, `no_statement` when none has come for 36 hours. Null when neither.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:recon:read`.' }),
    ledger: z
      .object({
        stuck: countSchema.meta({
          description:
            'Journals that TigerBeetle and Postgres have not agreed on for ten minutes or more, in the whole ledger.',
        }),
      })
      .optional()
      .meta({
        description:
          'With `ops:ledger:read`, and only when the ledger is in TigerBeetle.',
      }),
    alerts: z
      .object({
        open: countSchema.meta({
          description:
            'Problems of the platform that are still there. The same for everyone.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest of those was found. Null when none is open.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:alerts:read`.' }),
    emergencyStop: z
      .object({
        on: z.boolean().meta({
          description:
            'While on, no outbox event is handled and no sweeper runs.',
        }),
        changedAt: timestampSchema.nullable().meta({
          description:
            'When the switch was last turned on or off. Null when it never was.',
        }),
      })
      .meta({ description: 'For everyone who opens the console.' }),
  })
  .meta({ id: 'OpsOverview' })

export const getOpsOverviewContract = defineContract({
  operationId: 'getOpsOverview',
  method: 'GET',
  path: '/api/ops/v1/overview',
  summary: 'What waits for a person, in each area of the console',
  description:
    "The counts of the console's home, and whether the emergency stop is on. Each count is there only when the caller's roles read its area, and each is counted as its own list or sweeper counts it.",
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:console:access',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: { description: 'The counts.', body: opsOverviewSchema },
  },
})
