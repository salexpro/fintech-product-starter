import 'server-only'

import { z } from 'zod'

import { defineContract } from '../contract'

// The routes a scheduler calls. They need the CRON_SECRET as a bearer
// token and answer 503 on a deployment that has none. See ADR 0007.

const count = z.int().min(0)

const outboxDrainSchema = z
  .object({
    claimed: count.meta({ description: 'Events this run claimed.' }),
    done: count.meta({ description: 'Handled and marked done.' }),
    retried: count.meta({
      description: 'Failed and scheduled for another attempt.',
    }),
    dead: count.meta({
      description: 'Failed for the last time. These need a person.',
    }),
    released: count.meta({
      description: 'Claimed, then given back because the budget ran out.',
    }),
    lost: count.meta({
      description: 'Claims another run had taken over in the meantime.',
    }),
    reclaimed: count.meta({
      description: 'Stale claims of other runs that this one put back.',
    }),
    stopped: z.boolean().meta({
      description: 'Whether the emergency stop was on.',
    }),
    outOfTime: z.boolean().meta({
      description: 'Whether the drain ended because its budget ran out.',
    }),
  })
  .meta({ id: 'OutboxDrain' })

const watchSchema = z
  .object({
    status: z.enum(['done', 'failed']).meta({
      description:
        '`failed`: the watch threw, and the log has the error. The rest of the run went on, and the watcher outside is not called.',
    }),
    opened: count.meta({
      description: 'Problems it found that were not known.',
    }),
    closed: count.meta({ description: 'Problems that are over.' }),
    sent: count.meta({ description: 'Messages the channel took.' }),
  })
  .meta({
    id: 'AlertWatchRun',
    description:
      'What the watch did. It looks every few minutes at most, so most runs count nothing.',
  })

const backgroundWorkSchema = z
  .object({
    stopped: z.boolean().meta({
      description:
        'Whether the emergency stop was on. Nothing ran from that point, and nothing is lost: it runs once the switch is off.',
    }),
    outOfTime: z.boolean().meta({
      description:
        'Whether work was left because the budget ran out. The next run picks it up.',
    }),
    alerts: watchSchema,
    outbox: outboxDrainSchema,
    sweepers: z.array(
      z.object({
        name: z.string(),
        handled: count.meta({ description: 'Rows it moved along.' }),
        stuck: count.meta({
          description:
            'Rows past a deadline of their flow that it had to leave, because an outbox event of theirs is unfinished, or for some flows dead. They wait for a person.',
        }),
        status: z.enum(['done', 'failed', 'skipped']).meta({
          description:
            '`failed`: it threw, and the log has the error. `skipped`: the stop was on or no time was left.',
        }),
      })
    ),
    handled: count.meta({
      description: 'Rows the sweepers moved along, all together.',
    }),
    stuck: count.meta({
      description:
        'Overdue rows the sweepers had to leave, all together. See the runbook for background work.',
    }),
    failed: count.meta({ description: 'Sweepers that threw.' }),
  })
  .meta({
    id: 'BackgroundWork',
    description: 'What one run of background work did, as counts.',
  })

const dailyBody = z.object({
  purged: z.object({
    stepUpGrants: count.meta({
      description: 'Step-up grants that expired more than a day ago.',
    }),
    rateLimitBuckets: count.meta({
      description: 'Rate limit counters whose window has ended.',
    }),
    idempotencyRecords: count.meta({
      description: 'Idempotency records whose key is free again.',
    }),
    passkeyChallenges: count.meta({
      description: 'Passkey challenges nobody answered in time.',
    }),
    passwordLinks: count.meta({
      description:
        'Links to a new password that ran out, and requests for one that led to none.',
    }),
    businessApplications: count.meta({
      description:
        'Business applications that ended unverified, whose names were removed.',
    }),
    travelRuleNames: count.meta({
      description:
        'Travel Rule records and removed addresses whose names were deleted.',
    }),
  }),
  work: backgroundWorkSchema,
})

export const runCronTickContract = defineContract({
  operationId: 'runCronTick',
  method: 'POST',
  path: '/api/cron/tick',
  summary: 'Run background work once',
  description:
    'Looks whether money has stopped moving and tells somebody, then drains the outbox and runs each sweeper within a budget of 20 seconds, and answers with what it did. Safe to call at any time and from several callers at once. With the emergency stop on it does the first part only, and says so.',
  tag: 'Cron',
  auth: 'cron',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 6, windowSeconds: 60 },
  request: {},
  responses: {
    200: { description: 'What the run did.', body: backgroundWorkSchema },
  },
})

const dailySettings = {
  path: '/api/cron/daily',
  tag: 'Cron',
  auth: 'cron',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 6, windowSeconds: 3600 },
  request: {},
  responses: {
    200: {
      description: 'What was removed, and what the run of work did.',
      body: dailyBody,
    },
  },
} as const

export const runCronDailyContract = defineContract({
  ...dailySettings,
  operationId: 'runCronDaily',
  method: 'POST',
  summary: 'Run the daily clean-up',
  description:
    'Removes expired step-up grants, rate limit counters, idempotency records and passkey challenges, and the names in old business applications that ended unverified. Then it runs background work once, as the tick does. Nothing that is evidence is removed. Safe to call again.',
})

export const runCronDailyGetContract = defineContract({
  ...dailySettings,
  operationId: 'runCronDailyGet',
  method: 'GET',
  summary: 'Run the daily clean-up, for a scheduler that sends GET',
  description:
    'The same as the POST. It exists because the hosting platform calls its cron jobs with GET. It changes data all the same, so nothing but a scheduler should call it.',
})
