import 'server-only'

import { z } from 'zod'

import { ALERT_CHECKS, ALERT_SEVERITIES } from '~domain/alerts/checks'
import {
  ALERT_ACTIONS,
  ALERT_ERROR_CODES,
  ALERT_GATE_REASONS,
} from '~domain/alerts/gate'
import { WATCHED_STATUSES } from '~domain/alerts/watched'
import { ALERT_MESSAGE_KINDS } from '~domain/alerts/words'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'
import {
  actionGateSchemas,
  expectedVersionSchema,
  pageLimit,
  staleRecordProblem,
  versionSchema,
} from './shared'

// What is wrong with the platform, who is on it, and what is watched. An
// alert names no customer, no record and no amount, and does not count the
// records behind it. Every member of staff reads the same ones.

const time = z.iso.datetime()

/** Which alerts to list. */
export const ALERT_LIST_VIEWS = ['open', 'past'] as const
export type AlertListView = (typeof ALERT_LIST_VIEWS)[number]

const { actions: actionsSchema } = actionGateSchemas({
  name: 'Alert',
  record: 'the alert',
  actions: ALERT_ACTIONS,
  reasons: ALERT_GATE_REASONS,
})

const messageSchema = z
  .object({
    id: z.string(),
    kind: z.enum(ALERT_MESSAGE_KINDS).meta({
      description:
        '`opened`: it began. `reminder`: it goes on. `closed`: it is over.',
    }),
    times: z.int().min(1).meta({
      description:
        'How often this was said. Only a reminder is said more than once, and the latest of them is here.',
    }),
    text: z.string().meta({ description: 'The text, as it leaves the app.' }),
    createdAt: time,
    sentAt: time.nullable().meta({
      description: 'When the channel took it. Null while it has not.',
    }),
    lastError: z.string().nullable().meta({
      description:
        'Why the last try failed, as a code, while it has not got out.',
    }),
  })
  .meta({ id: 'AlertMessage' })

export const alertSchema = z
  .object({
    id: z.uuid(),
    check: z.string().meta({
      description: `What found it: ${ALERT_CHECKS.map((check) => `\`${check}\``).join(', ')}, or one of another version of the app. docs/alerts.md says what each looks at.`,
    }),
    subject: z.string().meta({
      description: 'What of it: the key of a switch, a flow, a queue.',
    }),
    severity: z.enum(ALERT_SEVERITIES).meta({
      description:
        '`now` is a stop, which reaches more customers the longer it lasts. `today` is work that waits.',
    }),
    title: z.string(),
    detail: z.string(),
    todo: z.string().meta({ description: 'What to do about it.' }),
    screen: z.string().meta({
      description:
        'The path of the screen of the console to do it on, with its view.',
    }),
    openedAt: time,
    closedAt: time.nullable().meta({
      description:
        'When it was over. An alert ends when its problem is gone, and nobody can close one.',
    }),
    taken: z
      .object({
        by: z.object({ id: z.string(), name: z.string().nullable() }),
        at: time,
      })
      .nullable()
      .meta({ description: 'Who is on it. Null for nobody.' }),
    messages: z.array(messageSchema).meta({
      description:
        'What was said about it, the latest first: that it is over, the last reminder, and that it began.',
    }),
    version: versionSchema,
    actions: actionsSchema,
  })
  .meta({ id: 'Alert', description: 'Something that is wrong, or was.' })

export const alertWatchSchema = z
  .object({
    checkedAt: time.nullable().meta({
      description: 'When the app last looked. Null before the first time.',
    }),
    channel: z
      .object({
        adapter: z.string().meta({
          description: 'The adapter of `ALERTS_PROVIDER`. `mock` tells nobody.',
        }),
        waitingSince: time.nullable().meta({
          description:
            'Since when the oldest message waits that does not get out: one that was tried in vain, or has waited for 15 minutes. Null for none.',
        }),
        lastError: z.string().nullable().meta({
          description: 'Why it has not, as a code.',
        }),
      })
      .meta({ description: 'Where messages go.' }),
    outside: z
      .object({
        isSet: z.boolean().meta({
          description: 'Whether `HEARTBEAT_URL` is set.',
        }),
        calledAt: time.nullable().meta({
          description: 'The last call that was answered.',
        }),
      })
      .meta({
        description:
          'The service that tells somebody when the app itself falls silent.',
      }),
    watched: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        toldWhen: z.string(),
        now: z.string(),
        status: z.enum(WATCHED_STATUSES).meta({
          description:
            '`soon`: not as it should be, and somebody is told if it goes on. `alert`: one about it is open. `cannot_tell`: there is nothing to tell it from, or not enough.',
        }),
      })
    ),
  })
  .meta({
    id: 'AlertWatch',
    description: 'What is watched, and how it stands.',
  })

const readOf = {
  method: 'GET',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:alerts:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
} as const

export const listAlertsContract = defineContract({
  ...readOf,
  operationId: 'listAlerts',
  path: '/api/ops/v1/alerts',
  summary: 'Alerts, a page at a time',
  description:
    'The open ones (`view=open`, the default) come most urgent first, then oldest first, all on one page. The ones that are over come newest first. Pass `nextCursor` back as `cursor` for the next page.',
  request: {
    query: z.object({
      view: z.enum(ALERT_LIST_VIEWS).optional().meta({
        description: '`open` when left out.',
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before. For `view=past`.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Past alerts per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of alerts.',
      body: z.object({
        alerts: z.array(alertSchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getAlertWatchContract = defineContract({
  ...readOf,
  operationId: 'getAlertWatch',
  path: '/api/ops/v1/alerts/watch',
  summary: 'What is watched, and how it stands',
  description:
    'Every check with its reading of now, where messages go, and whether they get there.',
  request: {},
  responses: { 200: { description: 'The watch.', body: alertWatchSchema } },
})

export const takeAlertContract = defineContract({
  operationId: 'takeAlert',
  method: 'POST',
  path: '/api/ops/v1/alerts/{alertId}/take',
  summary: 'Say that you are on it',
  description:
    'Shows the others who has the alert. One with the severity `now` is then said again less often. It ends nothing: the alert is over when its problem is. Somebody else can take it from you. Send the `version` you looked at as `expectedVersion`.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:alerts:take',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: z.object({
      alertId: z.uuid().meta({ description: 'The id of the alert.' }),
    }),
    body: z.object({ expectedVersion: expectedVersionSchema }),
  },
  responses: {
    200: { description: 'The alert, taken by you.', body: alertSchema },
  },
  problems: [
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'There is no alert with this id.',
    },
    staleRecordProblem,
    {
      status: 409,
      code: ALERT_ERROR_CODES.over,
      description: 'Its problem is gone already.',
    },
    {
      status: 409,
      code: ALERT_ERROR_CODES.already_yours,
      description: 'You have taken it.',
    },
  ],
})
