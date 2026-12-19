import type { Permission } from '../authz/permissions'
import type { JourneyCheck } from '../demo/journeys'
import {
  firstRefusal,
  gateOf,
  needsPermission,
  needsSameTour,
  needsState,
  type GateRule,
  type OtherTourReason,
} from '../ops/gate'
import type { ApiKeyState } from './api-keys'
import {
  MAX_ACTIVE_WEBHOOK_ENDPOINTS,
  type WebhookDeliveryState,
  type WebhookEndpointStatus,
} from './webhooks'

/**
 * What a member of staff may do with a key, an endpoint and a delivery
 * on the integrations screens, and why not. The server asks the same
 * functions before it acts (src/domain/ops/gate.ts).
 */
export const INTEGRATION_ERROR_CODES = {
  key_not_active: 'API_KEY_NOT_ACTIVE',
  endpoint_active: 'WEBHOOK_ENDPOINT_ACTIVE',
  endpoint_paused: 'WEBHOOK_ENDPOINT_PAUSED',
  /** As many endpoints are active as can be at once. */
  endpoint_limit: 'WEBHOOK_ENDPOINT_LIMIT',
  delivery_waiting: 'WEBHOOK_DELIVERY_WAITING',
} as const

const MANAGE = 'INTEGRATIONS_MANAGE_NOT_PERMITTED'

/** Every reason one of the three gates can give. */
export const INTEGRATION_GATE_REASONS = [
  INTEGRATION_ERROR_CODES.key_not_active,
  INTEGRATION_ERROR_CODES.endpoint_active,
  INTEGRATION_ERROR_CODES.endpoint_paused,
  INTEGRATION_ERROR_CODES.endpoint_limit,
  INTEGRATION_ERROR_CODES.delivery_waiting,
  MANAGE,
  'DEMO_OTHER_TOUR',
] as const
export type IntegrationGateReason = (typeof INTEGRATION_GATE_REASONS)[number]

/** Who is asking, the same for each gate. */
interface Caller {
  permissions: readonly Permission[]
  /** In demo mode only: the journeys to compare. */
  journey?: JourneyCheck
}

/** The two rules every action ends with. */
const callerRules = (
  caller: Caller
): GateRule<typeof MANAGE | OtherTourReason>[] => [
  needsPermission(
    {
      permissions: caller.permissions,
      permission: 'ops:integrations:manage',
    },
    MANAGE,
    'Your role can look at integrations but cannot change them.'
  ),
  needsSameTour(caller.journey, 'Morgan'),
]

export const API_KEY_ACTIONS = ['rotate', 'revoke'] as const

export function apiKeyGate(input: Caller & { state: ApiKeyState }) {
  return gateOf(API_KEY_ACTIONS, () =>
    firstRefusal<IntegrationGateReason>([
      needsState(
        { state: input.state, accepted: ['active'] },
        INTEGRATION_ERROR_CODES.key_not_active,
        'This key no longer works, and cannot be brought back. Make a new one.'
      ),
      ...callerRules(input),
    ])
  )
}

export const WEBHOOK_ENDPOINT_ACTIONS = [
  'pause',
  'resume',
  'rotateSecret',
] as const

export function webhookEndpointGate(
  input: Caller & {
    status: WebhookEndpointStatus
    /** How many endpoints are active now, across the app. */
    activeEndpoints: number
  }
) {
  const { status } = input
  return gateOf(WEBHOOK_ENDPOINT_ACTIONS, (action) =>
    firstRefusal<IntegrationGateReason>([
      needsState(
        { state: status, accepted: action === 'pause' ? ['active'] : ALL },
        INTEGRATION_ERROR_CODES.endpoint_paused,
        'This endpoint is paused already.'
      ),
      needsState(
        { state: status, accepted: action === 'resume' ? ['paused'] : ALL },
        INTEGRATION_ERROR_CODES.endpoint_active,
        'This endpoint is active already.'
      ),
      {
        passes:
          action !== 'resume' ||
          input.activeEndpoints < MAX_ACTIVE_WEBHOOK_ENDPOINTS,
        reason: INTEGRATION_ERROR_CODES.endpoint_limit,
        message: endpointLimitMessage,
      },
      ...callerRules(input),
    ])
  )
}

const ALL: readonly WebhookEndpointStatus[] = ['active', 'paused']

/** Why one more endpoint cannot be active, made or resumed. */
export const endpointLimitMessage = `${MAX_ACTIVE_WEBHOOK_ENDPOINTS} endpoints are active, the most there can be. Pause one first.`

export const WEBHOOK_DELIVERY_ACTIONS = ['sendAgain'] as const

export function webhookDeliveryGate(
  input: Caller & {
    state: WebhookDeliveryState
    endpointStatus: WebhookEndpointStatus
  }
) {
  return gateOf(WEBHOOK_DELIVERY_ACTIONS, () =>
    firstRefusal<IntegrationGateReason>([
      needsState(
        { state: input.state, accepted: ['delivered', 'failed'] },
        INTEGRATION_ERROR_CODES.delivery_waiting,
        'This delivery is waiting to be sent already.'
      ),
      needsState(
        { state: input.endpointStatus, accepted: ['active'] },
        INTEGRATION_ERROR_CODES.endpoint_paused,
        'The endpoint is paused. Resume it first.'
      ),
      ...callerRules(input),
    ])
  )
}
