import 'server-only'

import type { Permission } from '~domain/authz/permissions'
import {
  OUTBOX_OPS_ERROR_CODES,
  type OutboxGateReason,
} from '~domain/outbox/ops-gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { otherTourProblem } from '~server/demo/journeys'
import { ApiProblem } from '~server/http/problem'
import { usersById } from '~server/ops/people'

/** The person asking, as the gates need them. */
export interface OpsViewer {
  id: string
  permissions: readonly Permission[]
}

/**
 * The refusal the API sends for an outbox action the gate does not
 * allow. A missing permission reads as any other FORBIDDEN.
 */
export function outboxRefusal(answer: {
  reason: OutboxGateReason
  message: string
}): ApiProblem {
  switch (answer.reason) {
    case 'OUTBOX_EVENT_NOT_DEAD':
      return new ApiProblem({
        status: 409,
        code: OUTBOX_OPS_ERROR_CODES.event_not_dead,
        detail: answer.message,
      })
    case 'OUTBOX_EVENT_NOT_HANDLED':
      return new ApiProblem({
        status: 409,
        code: OUTBOX_OPS_ERROR_CODES.event_not_handled,
        detail: answer.message,
      })
    case 'OUTBOX_SWITCH_UNKNOWN':
      return new ApiProblem({
        status: 404,
        code: OUTBOX_OPS_ERROR_CODES.switch_unknown,
        detail: answer.message,
      })
    case 'OUTBOX_MANAGE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
  }
}

/**
 * The names of the people with these ids, in one call (usersById). An
 * id the provider does not know, such as `system`, has no name.
 */
export async function namesOf(
  db: Executor,
  auth: AuthAdapter,
  ids: readonly (string | null)[]
): Promise<Map<string, string | null>> {
  const users = await usersById(db, auth, ids)
  return new Map(
    [...users].map(([id, user]) => [id, user?.name ?? null] as const)
  )
}
