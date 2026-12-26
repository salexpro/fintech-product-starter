import 'server-only'

import { z } from 'zod'

import { APPROVAL_ERROR_CODES } from '~domain/approvals/request'
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_SEVERITIES,
  AUDIT_TRIGGERS,
} from '~domain/audit/types'
import { PERMISSIONS } from '~domain/authz/permissions'
import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import {
  capabilityFor,
  INELIGIBLE_REASON_COPY,
  INELIGIBLE_REASONS,
  type Action,
} from '~domain/eligibility/capabilities'
import { ROLES } from '~domain/authz/roles'
import { ACCOUNT_KINDS, DIRECTIONS } from '~domain/ledger/accounts'
import { BUCKETS } from '~domain/ledger/buckets'
import { ROOM_STOPS } from '~domain/limits/room'
import {
  AUDIT_SUMMARY_FIELDS,
  type AuditSummaryField,
} from '~domain/ops/audit-summary'
import { TIMELINE_TONES } from '~domain/shared/timeline'
import { STEP_UP_METHODS, STEP_UP_SCOPES } from '~domain/step-up/policy'
import { API_ERROR_CODES, PROBLEM_CODES } from '~lib/api/problem'

import type { RouteProblem } from '../contract'

// Schemas that several contracts share. One with an `id` becomes a
// named component in the OpenAPI document, and a named type in the
// generated client.

/**
 * The `limit` of a list route: a whole number from 1 to `max`, written
 * in plain digits. Coercion read too much ("1e1" gave 10, "0x10" gave
 * 16, " " gave 0), so this takes digits only and leaves every other
 * text to fail the number check. With a `fallback` a missing limit is
 * that number, and without one it stays unset.
 */
export function pageLimit(options: {
  max: number
  fallback: number
}): z.ZodDefault<ReturnType<typeof limitNumber>>
export function pageLimit(options: {
  max: number
}): z.ZodOptional<ReturnType<typeof limitNumber>>
export function pageLimit({
  max,
  fallback,
}: {
  max: number
  fallback?: number
}) {
  const number = limitNumber(max)
  return fallback === undefined ? number.optional() : number.default(fallback)
}

const limitNumber = (max: number) =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && /^\d{1,9}$/.test(value)
        ? Number(value)
        : value,
    z.number().int().min(1).max(max)
  )

export const roleSchema = z.enum(ROLES).meta({
  id: 'Role',
  description: 'A role a user can hold.',
})

export const permissionSchema = z.enum(PERMISSIONS).meta({
  id: 'Permission',
  description: 'Something a role allows, as area:thing:verb.',
})

export const stepUpScopeSchema = z.enum(STEP_UP_SCOPES).meta({
  id: 'StepUpScope',
  description: 'What a step-up verification is for.',
})

export const stepUpMethodSchema = z.enum(STEP_UP_METHODS).meta({
  id: 'StepUpMethod',
  description: 'How a second factor can be proven.',
})

/**
 * An amount as the API sends it: a decimal string with every decimal of
 * its asset, such as "10.50" for dollars. Never a JSON number, which is
 * a float (ADR 0003). On the server it is a bigint of minor units, and
 * formatDecimal in src/domain/money/decimal.ts writes this form.
 */
export const decimalAmountSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)(\.\d+)?$/)
  .meta({
    id: 'Amount',
    description:
      'An amount of an asset as a decimal string with every decimal of that asset, such as "10.50" for dollars. Never a number. Its count of decimals is the `scale` of the asset.',
    example: '1250.00',
  })

export const assetSchema = z
  .object({
    code: z.string().meta({ description: 'Such as USD or ACUSD.' }),
    name: z.string(),
    kind: z.enum(['fiat', 'stablecoin', 'equity']),
    scale: z.int().min(0).max(18).meta({
      description:
        'Decimal places of the minor unit. Amounts of this asset are written with this many decimals.',
    }),
  })
  .meta({ id: 'Asset' })

export const userSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    twoFactorEnabled: z
      .boolean()
      .meta({ description: 'Whether the user has a second factor set up.' }),
  })
  .meta({ id: 'User' })

export const roomSchema = z
  .object({
    now: decimalAmountSchema.meta({
      description: 'The most that may move now, in the asset it is about.',
    }),
    stop: z.enum(ROOM_STOPS).meta({
      description:
        'What keeps it from being more. `BALANCE`: the customer has no more. `RECOVERY_HOLD`: somebody got back into the account a short while ago, and nothing leaves until it is over. `LIMIT_24_HOURS` and `LIMIT_30_DAYS`: the limits over time. `DEPOSIT_NOT_CLEARED`: the bank can still take the rest back. `SALE_NOT_SETTLED`: the broker has not paid for the rest yet.',
    }),
    next: z
      .object({
        at: z.iso.datetime(),
        more: decimalAmountSchema.meta({
          description: 'How much more than `now` may move from then on.',
        }),
      })
      .nullable()
      .meta({
        description:
          'When more may move if nothing else happens. Null when time alone brings no more.',
      }),
  })
  .meta({
    id: 'Room',
    description: 'How much may move now, and when more may.',
  })

/** Every error the API answers with. See src/lib/api/problem.ts. */
export const problemSchema = z
  .object({
    type: z.string().meta({ description: 'Always about:blank.' }),
    title: z.string().meta({ description: 'The HTTP status in words.' }),
    status: z.int(),
    code: z.enum(PROBLEM_CODES).meta({
      description: 'Stable and machine readable. Branch on this.',
    }),
    detail: z
      .string()
      .optional()
      .meta({ description: 'What went wrong, for a person to read.' }),
    requestId: z.string().optional(),
    errors: z
      .array(
        z.object({
          path: z.string().meta({
            description: 'Dotted path into the request, such as roles.0.',
          }),
          message: z.string(),
        })
      )
      .optional()
      .meta({ description: 'Field errors, with VALIDATION_FAILED.' }),
    scope: stepUpScopeSchema.optional().meta({
      description: 'The scope to verify for, with STEP_UP_REQUIRED.',
    }),
    retryAfterSeconds: z.int().optional(),
    room: roomSchema.optional().meta({
      description:
        'With LIMIT_REACHED, DEPOSIT_NOT_CLEARED, SALE_NOT_SETTLED and RECOVERY_HOLD.',
    }),
    ledger: z.literal('unreachable').optional().meta({
      description:
        'From the health check, when the database of the ledger does not answer.',
    }),
  })
  .meta({
    id: 'Problem',
    description: 'A problem document (RFC 9457) with a stable code.',
  })

/**
 * For the `problems` of a contract whose route calls requireCustomer:
 * what a signed-in user without a customer record is answered.
 */
export const customerRequiredProblem: RouteProblem = {
  status: 403,
  code: CUSTOMER_ERROR_CODES.required,
  description:
    'The signed-in user has no customer record, as with a member of staff.',
}

export const ineligibleReasonSchema = z.enum(INELIGIBLE_REASONS).meta({
  id: 'IneligibleReason',
  description:
    'Why an action is not open to the caller. The same code is the `code` of the 403 a write answers with.',
})

/**
 * For the `problems` of a contract whose route calls
 * requireCapability(db, session, action): every refusal that action can
 * meet. Withdrawing has one more than the others.
 */
export function ineligibleProblems(action: Action): RouteProblem[] {
  // Asked of the rules themselves, so the list cannot fall behind them
  const reachable = INELIGIBLE_REASONS.filter((reason) => {
    if (reason !== 'SECOND_FACTOR_REQUIRED') return true
    const withoutFactor = capabilityFor(action, {
      customer: { status: 'active', verifiedAt: new Date(0) },
      secondFactor: false,
    })
    return !withoutFactor.allowed
  })
  return reachable.map((reason) => ({
    status: 403,
    code: reason,
    description: INELIGIBLE_REASON_COPY[reason],
  }))
}

/**
 * What a list of the ops console calls the customer of a record. Only on
 * a list whose permission also opens the page of the record, which names
 * the customer (customerNames in src/server/ops/people.ts).
 */
export const customerNameSchema = z.string().nullable().meta({
  description:
    'The approved legal name of a business, or the name a person signs in with. Null when there is none.',
})

/**
 * In a response: how often the record has changed. A record that
 * people act on carries one.
 */
export const versionSchema = z.int().min(1).meta({
  description:
    'Goes up by one every time the record changes. Send it back as `expectedVersion` when you act on the record.',
})

/**
 * What the page told the person before they pressed. What one person let
 * through for a customer is added up over a day, so an action that needed
 * two people a moment ago may need one when it arrives.
 */
export const onlyAskSchema = z.boolean().optional().meta({
  description:
    'Files a request for a second person, also when one person would be enough by now. Send it when the page said that this only asks.',
})

/**
 * In the body of a write that acts on a record a person looked at:
 * the `version` it had when they looked.
 */
export const expectedVersionSchema = z.int().min(1).meta({
  description:
    'The `version` the record had when it was loaded. If it has changed since, the request is refused with STALE_RECORD and nothing is changed.',
})

/**
 * For the `problems` of a contract whose route calls assertFresh: the
 * record is no longer what the caller looked at.
 */
export const staleRecordProblem: RouteProblem = {
  status: 409,
  code: API_ERROR_CODES.stale_record,
  description:
    'The record changed since it was loaded. Nothing was changed. Load it again and decide again.',
}

/**
 * For the `problems` of an ops contract whose route moves money about a
 * record. It happens only with the ledger in TigerBeetle. A route that does
 * not list it answers 500 and logs it (define-route.ts).
 */
export const ledgerAheadProblem: RouteProblem = {
  status: 409,
  code: API_ERROR_CODES.ledger_ahead,
  description:
    'An earlier decision moved the money of this record and was lost before it was saved: the ledger shows it, and the record does not. The detail says what happened to the money, and which decision to make again. This request moved no money and saved nothing here. A cancel at the broker has reached the broker all the same.',
}

/**
 * One step of a record's story, for the person whose record it is. A
 * route builds its list with toTimeline in src/server/transitions, and
 * the Timeline component of the UI kit draws it.
 */
export const timelineEntrySchema = z
  .object({
    id: z.string().meta({ description: 'Unique in the list.' }),
    state: z.string().meta({
      description:
        "The state the record entered at this step, as the person is shown it: the same list as the record's public state, never a state the product keeps for itself.",
    }),
    at: z.iso.datetime().meta({ description: 'When it happened.' }),
    title: z.string().meta({
      description: 'What happened, in words for a person.',
    }),
    description: z.string().optional(),
    tone: z.enum(TIMELINE_TONES).meta({
      description:
        'How the step stands: `done`, `current` (under way), `upcoming` (not reached yet), `failed`, or `attention` (waiting for someone).',
    }),
  })
  .meta({ id: 'TimelineEntry' })

/** On the page of a record whose action can need a second person. */
export const recordApprovalSchema = z
  .object({
    needed: z.boolean().meta({
      description:
        'Whether the action that releases money, ends a parked transfer or raises a limit needs a second person now. The write then answers 202 and files a request.',
    }),
    because: z.string().nullable().meta({
      description:
        'Why it does although the amount alone would take one person: what the caller let through for this customer in the last 24 hours is added to it. Null otherwise.',
    }),
    pending: z
      .object({
        id: z.uuid(),
        requestedBy: z.object({ id: z.string(), name: z.string().nullable() }),
        expiresAt: z.iso.datetime(),
      })
      .nullable()
      .meta({ description: 'The request that waits for this record, if any.' }),
  })
  .meta({
    id: 'RecordApproval',
    description: "Where a second person's approval of a record stands.",
  })

/** For a write that files a request where a second person is needed. */
export const approvalPendingProblem: RouteProblem = {
  status: 409,
  code: APPROVAL_ERROR_CODES.pending,
  description:
    'A second person is needed, and a request for this record waits already.',
}

/** "A", "A or B", "A, B or C": a short list in words. */
function orList(items: readonly string[]): string {
  return items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`
}

/**
 * The schemas of a record's action gate (src/domain/ops/gate.ts): the
 * answer for one action, and the answers for every action, by name.
 * A record that people act on in the ops console carries the second as
 * `actions`, so the screen shows each button disabled with its reason
 * instead of one that fails after a click.
 *
 *     const { answer, actions } = actionGateSchemas({
 *       name: 'Transfer',
 *       record: 'the transfer',
 *       actions: TRANSFER_OPS_ACTIONS,
 *       reasons: TRANSFER_GATE_REASONS,
 *     })
 *
 * Named components `<name>ActionAnswer` and `<name>Actions`.
 */
export function actionGateSchemas<
  const Action extends string,
  const Reason extends string,
>(options: {
  /** The record's name in the API reference, such as `Hold`. */
  name: string
  /** The record in words, for the descriptions: `the hold`. */
  record: string
  actions: readonly [Action, ...Action[]]
  reasons: readonly [Reason, ...Reason[]]
}) {
  const answer = z
    .discriminatedUnion('allowed', [
      z.object({ allowed: z.literal(true) }),
      z.object({
        allowed: z.literal(false),
        reason: z.enum(options.reasons).meta({
          description: `Why not, as a stable code: ${orList(options.reasons)}.`,
        }),
        message: z.string().meta({ description: 'The same, in a sentence.' }),
      }),
    ])
    .meta({
      id: `${options.name}ActionAnswer`,
      description: `Whether the caller may take one action on ${options.record} now, and if not, why. The server asks the same rules when the action is sent.`,
    })

  const actions = z
    .object(
      Object.fromEntries(
        options.actions.map((action) => [action, answer])
      ) as Record<Action, typeof answer>
    )
    .meta({ id: `${options.name}Actions` })

  return { answer, actions }
}

/**
 * One row of a record's audit trail, as auditTrail in src/server/ops
 * reads it: who did what, how serious it was, and the fields that are
 * safe to show.
 */
export const auditTrailEntrySchema = z
  .object({
    id: z.string(),
    at: z.iso.datetime(),
    actor: z.object({
      type: z.enum(AUDIT_ACTOR_TYPES),
      id: z.string().nullable().meta({
        description: 'A user id for a person, null for the system.',
      }),
      name: z.string().nullable(),
    }),
    action: z.string().meta({ description: 'What was done: area.thing.verb.' }),
    severity: z.enum(AUDIT_SEVERITIES),
    trigger: z.enum(AUDIT_TRIGGERS),
    requestId: z.string().nullable(),
    changes: z
      .array(
        z.object({
          field: z.enum(
            Object.keys(AUDIT_SUMMARY_FIELDS) as [
              AuditSummaryField,
              ...AuditSummaryField[],
            ]
          ),
          label: z.string(),
          before: z.string().nullable(),
          after: z.string().nullable(),
        })
      )
      .meta({
        description:
          'A few plain fields, before and after. Provider answers, errors and anything nested are never here.',
      }),
    people: z
      .array(z.object({ id: z.string(), name: z.string().nullable() }))
      .optional()
      .meta({
        description:
          'Who the user ids in `changes` are, such as who asked for it. Left out when there are none.',
      }),
  })
  .meta({ id: 'AuditTrailEntry' })

/**
 * A record's audit trail, as auditTrail in src/server/ops reads it. A
 * detail screen sends it as `auditTrail: auditTrailSchema.nullable()`:
 * null for a caller whose roles do not read the audit log.
 */
export const auditTrailSchema = z
  .object({
    entries: z.array(auditTrailEntrySchema).meta({
      description: 'The rows about the record, oldest first.',
    }),
    truncated: z.boolean().meta({
      description:
        'True when the record has more rows than were sent. The latest ones are sent.',
    }),
  })
  .meta({ id: 'AuditTrail' })

/**
 * A ledger journal and its lines, as postingsFor in src/server/ops
 * reads them, for a detail screen that shows what a record moved.
 */
export const ledgerPostingSchema = z
  .object({
    id: z.string(),
    kind: z.string().meta({ description: 'Such as deposit.settled.' }),
    reference: z.string().meta({
      description: 'The record it happened to: a transfer, an order, a fill.',
    }),
    postedAt: z.iso.datetime(),
    memo: z.string().nullable(),
    reversesJournalId: z.string().nullable().meta({
      description: 'The journal this one undoes, for a .reverted kind.',
    }),
    entries: z.array(
      z.object({
        account: z.object({
          code: z.string(),
          name: z.string(),
          kind: z.enum(ACCOUNT_KINDS),
          customerId: z.string().nullable(),
        }),
        bucket: z.object({ code: z.enum(BUCKETS), name: z.string() }),
        asset: z.string(),
        amount: decimalAmountSchema,
        side: z.enum(DIRECTIONS),
      })
    ),
  })
  .meta({
    id: 'LedgerPosting',
    description: 'A journal, debits first, with every amount a decimal string.',
  })
