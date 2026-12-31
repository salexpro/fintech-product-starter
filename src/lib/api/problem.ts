import { ALERT_ERROR_CODES } from '~domain/alerts/gate'
import { APPROVAL_ERROR_CODES } from '~domain/approvals/request'
import { BUSINESS_ERROR_CODES } from '~domain/business/errors'
import { HOLD_ERROR_CODES } from '~domain/compliance/holds'
import { CONVERSION_ERROR_CODES } from '~domain/conversions/conversion'
import { CONVERSION_OPS_ERROR_CODES } from '~domain/conversions/ops-gate'
import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import { CUSTOMER_OPS_ERROR_CODES } from '~domain/customers/ops-gate'
import { CUSTOMER_STATUS_ERROR_CODES } from '~domain/customers/status-change'
import { DEMO_JOURNEY_CODES } from '~domain/demo/journeys'
import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import { DEMO_ERROR_CODES } from '~domain/demo/visitors'
import { INELIGIBLE_REASONS } from '~domain/eligibility/capabilities'
import { INTEGRATION_ERROR_CODES } from '~domain/integrations/gate'
import { IDEMPOTENCY_ERROR_CODES } from '~domain/idempotency/outcome'
import { MARKET_ERROR_CODES } from '~domain/market/quote'
import { ONBOARDING_ERROR_CODES } from '~domain/onboarding/errors'
import {
  ORDER_BROKER_ERROR_CODES,
  ORDER_OPS_ERROR_CODES,
} from '~domain/orders/ops-gate'
import { LEVEL_ERROR_CODES } from '~domain/limits/level-gate'
import { ROOM_ERROR_CODES } from '~domain/limits/room'
import { ORDER_ERROR_CODES } from '~domain/orders/order'
import { OUTBOX_OPS_ERROR_CODES } from '~domain/outbox/ops-gate'
import { PASSKEY_ERROR_CODES } from '~domain/passkeys/passkey'
import { RECON_ERROR_CODES } from '~domain/reconciliation/gate'
import { RECOVERY_ERROR_CODES } from '~domain/recovery/recovery'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import {
  TRANSFER_OPS_ERROR_CODES,
  TRANSFER_RESOLVE_ERROR_CODES,
} from '~domain/transfers/ops-gate'
import { TRANSFER_ERROR_CODES } from '~domain/transfers/transfer'
import { TRAVEL_RULE_ERROR_CODES } from '~domain/travel-rule/ops-gate'

/**
 * How the API reports an error: a problem document (RFC 9457) with one
 * extra field the client can rely on, `code`. Messages are for people
 * and may change. Codes are for programs and do not.
 */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

/** The codes that are not specific to one feature. */
export const API_ERROR_CODES = {
  /** No session, or one that has ended. Sign in again. */
  unauthenticated: 'UNAUTHENTICATED',
  /** Signed in, but the role does not allow this. */
  forbidden: 'FORBIDDEN',
  /**
   * An ops route called with a credential that is not a person's
   * session, such as an API key. The console is for people.
   */
  ops_session_required: 'OPS_SESSION_REQUIRED',
  /** A write that came from another site. Browsers only. */
  cross_site_request: 'CROSS_SITE_REQUEST',
  not_found: 'NOT_FOUND',
  /**
   * The record changed since the caller loaded it. Load it again and
   * decide again. Nothing was changed by this request.
   */
  stale_record: 'STALE_RECORD',
  /**
   * An earlier decision about the record has moved its money, and was lost
   * before it was saved. This request moved none. Load the record again, and
   * make the earlier decision again if it still does not show.
   */
  ledger_ahead: 'LEDGER_AHEAD',
  /**
   * Another request or a payment on its way holds what this one needs, and
   * did not let go in time. Nothing was changed. Send it again.
   */
  record_busy: 'RECORD_BUSY',
  /** The request body is not JSON. */
  invalid_json: 'INVALID_JSON',
  unsupported_media_type: 'UNSUPPORTED_MEDIA_TYPE',
  payload_too_large: 'PAYLOAD_TOO_LARGE',
  /** A field is missing or wrong. `errors` says which. */
  validation_failed: 'VALIDATION_FAILED',
  rate_limited: 'RATE_LIMITED',
  idempotency_key_required: 'IDEMPOTENCY_KEY_REQUIRED',
  idempotency_key_invalid: 'IDEMPOTENCY_KEY_INVALID',
  /** This deployment has no database yet. */
  database_not_configured: 'DATABASE_NOT_CONFIGURED',
  /** The selected auth provider is a stub. */
  auth_not_configured: 'AUTH_NOT_CONFIGURED',
  /** This deployment has no CRON_SECRET, so its scheduled routes are off. */
  cron_not_configured: 'CRON_NOT_CONFIGURED',
  /** Demo mode is on, and the database is not marked as the demo's. */
  demo_database_not_marked: 'DEMO_DATABASE_NOT_MARKED',
  /** Another reset of the demo is running. Try again in a minute. */
  demo_reset_running: 'DEMO_RESET_RUNNING',
  /** Something the request needs is down. Try again later. */
  service_unavailable: 'SERVICE_UNAVAILABLE',
  internal_error: 'INTERNAL_ERROR',
} as const

/** Every code the API can answer with. */
export const PROBLEM_CODES = [
  ...Object.values(API_ERROR_CODES),
  ...Object.values(IDEMPOTENCY_ERROR_CODES),
  ...Object.values(STEP_UP_ERROR_CODES),
  ...Object.values(PASSKEY_ERROR_CODES),
  ...Object.values(RECOVERY_ERROR_CODES),
  // Why a customer may not do something. CUSTOMER_REQUIRED is among them.
  ...INELIGIBLE_REASONS,
  ...Object.values(CUSTOMER_STATUS_ERROR_CODES),
  ...Object.values(CUSTOMER_OPS_ERROR_CODES),
  // An application of the wrong kind: a person's for a business, or the
  // other way round
  CUSTOMER_ERROR_CODES.is_business,
  CUSTOMER_ERROR_CODES.is_person,
  'ROLE_CHANGE_OWN_ADMIN',
  ...Object.values(ONBOARDING_ERROR_CODES),
  ...Object.values(BUSINESS_ERROR_CODES),
  ...Object.values(HOLD_ERROR_CODES),
  ...Object.values(ORDER_ERROR_CODES),
  ...Object.values(MARKET_ERROR_CODES),
  ...Object.values(CONVERSION_ERROR_CODES),
  ...Object.values(TRANSFER_ERROR_CODES),
  ...Object.values(ROOM_ERROR_CODES),
  ...Object.values(LEVEL_ERROR_CODES),
  ...Object.values(TRANSFER_OPS_ERROR_CODES),
  ...Object.values(TRANSFER_RESOLVE_ERROR_CODES),
  ...Object.values(TRAVEL_RULE_ERROR_CODES),
  ...Object.values(ORDER_OPS_ERROR_CODES),
  ...Object.values(ORDER_BROKER_ERROR_CODES),
  ...Object.values(CONVERSION_OPS_ERROR_CODES),
  ...Object.values(OUTBOX_OPS_ERROR_CODES),
  ...Object.values(RECON_ERROR_CODES),
  ...Object.values(ALERT_ERROR_CODES),
  ...Object.values(APPROVAL_ERROR_CODES),
  ...Object.values(INTEGRATION_ERROR_CODES),
  // The public demo's limits, answered in demo mode only
  ...Object.values(DEMO_LIMIT_CODES),
  ...Object.values(DEMO_ERROR_CODES),
  ...Object.values(DEMO_JOURNEY_CODES),
] as const
export type ProblemCode = (typeof PROBLEM_CODES)[number]

/** One thing wrong with one field. */
export interface FieldProblem {
  /** Dotted path into the request, such as `roles.0`. Empty for the whole body. */
  path: string
  message: string
}

export interface Problem {
  /** Always `about:blank`: the code carries the meaning. */
  type: string
  /** The HTTP status in words. */
  title: string
  status: number
  /** Stable and machine readable. */
  code: string
  /** What went wrong, in a sentence a person can read. */
  detail?: string
  /** Ties the response to the server's log lines and audit rows. */
  requestId?: string
  /** Field errors, with VALIDATION_FAILED. */
  errors?: FieldProblem[]
  /** The step-up scope to verify for, with STEP_UP_REQUIRED. */
  scope?: string
  /** How long to wait before trying again. */
  retryAfterSeconds?: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Reads a problem document from a parsed response body. Returns null for
 * anything else, such as an HTML error page from a proxy. Unknown fields
 * are dropped and wrong types are ignored, so a caller can trust every
 * field it gets.
 */
export function parseProblem(body: unknown): Problem | null {
  if (!isRecord(body)) return null
  const { status, code } = body
  if (typeof status !== 'number' || typeof code !== 'string') return null

  const errors = Array.isArray(body.errors)
    ? body.errors.flatMap((entry): FieldProblem[] =>
        isRecord(entry) &&
        typeof entry.path === 'string' &&
        typeof entry.message === 'string'
          ? [{ path: entry.path, message: entry.message }]
          : []
      )
    : []

  return {
    type: typeof body.type === 'string' ? body.type : 'about:blank',
    title: typeof body.title === 'string' ? body.title : '',
    status,
    code,
    ...(typeof body.detail === 'string' ? { detail: body.detail } : {}),
    ...(typeof body.requestId === 'string'
      ? { requestId: body.requestId }
      : {}),
    ...(errors.length > 0 ? { errors } : {}),
    ...(typeof body.scope === 'string' ? { scope: body.scope } : {}),
    ...(typeof body.retryAfterSeconds === 'number'
      ? { retryAfterSeconds: body.retryAfterSeconds }
      : {}),
  }
}
