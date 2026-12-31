import 'server-only'

import { z } from 'zod'

import { ALERT_SEVERITIES } from '~domain/alerts/checks'
import { MONEY_DAYS } from '~domain/ops/money-days'
import { IMPORT_PROBLEMS } from '~domain/reconciliation/statement'

import { defineContract } from '../contract'
import { decimalAmountSchema } from './shared'

// The home of the ops console: what needs attention in each area, whether
// the emergency stop is on, and the figures of money. Each count and each
// figure is there only for a caller whose roles read its area.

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
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest of those was appended. Null when none is dead.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:outbox:read`.' }),
    orders: z
      .object({
        stuck: countSchema.meta({
          description:
            'Orders the sweeper leaves for a person, as it counts them on every run, without your own.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest of those was placed. Null when none is stuck.',
        }),
      })
      .optional()
      .meta({ description: 'With `ops:orders:read`.' }),
    conversions: z
      .object({
        stuck: countSchema.meta({
          description:
            'Conversions the sweeper leaves for a person, as it counts them on every run, without your own.',
        }),
        oldestAt: timestampSchema.nullable().meta({
          description:
            'When the oldest of those was asked for. Null when none is stuck.',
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
        platform: z
          .array(
            z.object({
              id: z.uuid(),
              check: z.string().meta({
                description: 'What found it, as in the list of alerts.',
              }),
              severity: z.enum(ALERT_SEVERITIES),
              title: z.string(),
              openedAt: timestampSchema,
            })
          )
          .meta({
            description:
              'The open ones that are not about a queue counted here, the oldest first. The same for everyone. One about a queue is left to its count, which leaves out your own records.',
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
  summary: 'What needs attention, in each area of the console',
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

const dayAmounts = {
  in: decimalAmountSchema.meta({ description: 'What came in, in dollars.' }),
  out: decimalAmountSchema.meta({ description: 'What went out, in dollars.' }),
}

const levelSchema = z.object({
  now: decimalAmountSchema,
  yesterday: decimalAmountSchema.meta({
    description: 'What it was at the same time yesterday.',
  }),
})

const opsMoneySchema = z
  .object({
    settled: z
      .object({
        today: z.object(dayAmounts),
        yesterday: z.object(dayAmounts).meta({
          description: 'Yesterday, up to the same time of the day.',
        }),
        days: z
          .array(
            z.object({
              day: z.iso.date().meta({ description: 'A day in UTC.' }),
              ...dayAmounts,
            })
          )
          .meta({
            description: `The last ${MONEY_DAYS} days, the oldest first. The last one is today, and has what \`today\` has.`,
          }),
      })
      .optional()
      .meta({
        description:
          'With `ops:transfers:read`. A transfer counts on the day it settled, and the other way on the day it came back.',
      }),
    held: levelSchema.optional().meta({
      description:
        'With `ops:holds:read`. What the open screening holds stop, in dollars.',
    }),
    difference: levelSchema
      .extend({
        breaks: z.int().min(0).meta({
          description: 'How many open breaks `now` is in.',
        }),
      })
      .optional()
      .meta({
        description:
          'With `ops:recon:read`. What the open differences with the bank come to, each by its size.',
      }),
  })
  .meta({ id: 'OpsMoney' })

export const getOpsMoneyContract = defineContract({
  operationId: 'getOpsMoney',
  method: 'GET',
  path: '/api/ops/v1/overview/money',
  summary: "The figures of money on the console's home",
  description:
    "What came in and went out today and on each of the last days, what is held for a person and what does not agree with the bank, each next to the same time yesterday. In dollars: one ACUSD counts as one. Days are in UTC, as the bank's are. Nothing about your own customer account is in any of them.",
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:console:access',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: { description: 'The figures.', body: opsMoneySchema },
  },
})
