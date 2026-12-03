import 'server-only'

import { z } from 'zod'

import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'

// The nightly reset of the public demo. A scheduler calls it with the
// CRON_SECRET, as it calls the other cron routes, and it exists only
// in demo mode. See docs/runbooks/demo-reset.md.

/** How old the world must be before a scheduled call resets it. */
export const DEMO_RESET_MIN_AGE_HOURS = 20

const demoResetBody = z
  .object({
    status: z.enum(['reset', 'skipped']).meta({
      description: `\`reset\`: the database was emptied and the demo world built again. \`skipped\`: the world was built less than ${DEMO_RESET_MIN_AGE_HOURS} hours ago, so nothing changed.`,
    }),
    epoch: z.int().min(1).meta({
      description:
        'The number of the world now: 1 after `pnpm demo:seed`, and one more after each reset.',
    }),
    builtAt: z.iso.datetime().meta({
      description:
        'When the world now in place was built: by this reset, or by the one before a skip.',
    }),
    durationMs: z.int().min(0).nullable().meta({
      description: 'How long the reset took. Null when it skipped.',
    }),
    detail: z.string().meta({ description: 'What happened, in a sentence.' }),
  })
  .meta({ id: 'DemoReset' })

const demoResetProblems = [
  {
    status: 404,
    code: API_ERROR_CODES.not_found,
    description:
      'Demo mode is off. Outside the demo this route does not exist, whoever asks.',
  },
  {
    status: 409,
    code: API_ERROR_CODES.demo_database_not_marked,
    description:
      'The database is not marked as the demo database, so the reset empties nothing. Run `pnpm demo:seed` on it first.',
  },
] as const

const demoResetSettings = {
  path: '/api/cron/demo-reset',
  tag: 'Cron',
  auth: 'cron',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 6, windowSeconds: 3600 },
  problems: demoResetProblems,
} as const

export const runCronDemoResetContract = defineContract({
  ...demoResetSettings,
  operationId: 'runCronDemoReset',
  method: 'POST',
  summary: 'Reset the demo',
  description: `Empties the demo database and builds the demo world again, in one transaction. It skips, and says so, when the world was built less than ${DEMO_RESET_MIN_AGE_HOURS} hours ago, unless \`force=true\`. Two calls at once run one after the other.`,
  request: {
    query: z.object({
      force: z
        .enum(['true', 'false'])
        .optional()
        .meta({
          description: `\`true\` resets even when the world is less than ${DEMO_RESET_MIN_AGE_HOURS} hours old.`,
        }),
    }),
  },
  responses: {
    200: {
      description: 'What the call did: a reset, or a skip.',
      body: demoResetBody,
    },
  },
})

export const runCronDemoResetGetContract = defineContract({
  ...demoResetSettings,
  operationId: 'runCronDemoResetGet',
  method: 'GET',
  summary: 'Reset the demo, for a scheduler that sends GET',
  description: `The same as the POST without \`force\`: it skips when the world was built less than ${DEMO_RESET_MIN_AGE_HOURS} hours ago. It exists because the hosting platform calls its cron jobs with GET. It empties the database all the same, so nothing but a scheduler should call it.`,
  request: {},
  responses: {
    200: {
      description: 'What the call did: a reset, or a skip.',
      body: demoResetBody,
    },
  },
})
