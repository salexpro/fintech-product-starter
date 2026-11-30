import 'server-only'

import { z } from 'zod'

import { ACTIONS, type Action } from '~domain/eligibility/capabilities'
import { CREDENTIAL_KINDS } from '~server/auth/adapter'

import { defineContract } from '../contract'
import {
  ineligibleReasonSchema,
  permissionSchema,
  roleSchema,
  userSchema,
} from './shared'

const capabilitySchema = z
  .discriminatedUnion('allowed', [
    z.object({ allowed: z.literal(true) }),
    z.object({ allowed: z.literal(false), reason: ineligibleReasonSchema }),
  ])
  .meta({
    id: 'Capability',
    description: 'Whether one action is open to the caller, and if not, why.',
  })

// One required entry per action, so the client's type names them all
const capabilitiesSchema = z
  .object(
    Object.fromEntries(
      ACTIONS.map((action) => [action, capabilitySchema])
    ) as Record<Action, typeof capabilitySchema>
  )
  .meta({ id: 'Capabilities' })

export const getMeContract = defineContract({
  operationId: 'getMe',
  method: 'GET',
  path: '/api/v1/me',
  summary: 'The signed-in user, with roles and permissions',
  description:
    'What the interface needs to decide what to show. The server checks every permission again on each request, so this is a hint and never the gate.',
  tag: 'Account',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The caller.',
      body: z.object({
        user: userSchema,
        roles: z.array(roleSchema),
        permissions: z.array(permissionSchema),
        credentialKind: z.enum(CREDENTIAL_KINDS),
        sessionExpiresAt: z.iso.datetime(),
        stepUpEnforced: z.boolean().meta({
          description:
            'False while the step-up kill switch is on. Protected routes then ask for no grant, so the interface should not ask for a code before it sends.',
        }),
      }),
    },
  },
})

export const getCapabilitiesContract = defineContract({
  operationId: 'getCapabilities',
  method: 'GET',
  path: '/api/v1/me/capabilities',
  summary: 'What the signed-in user may do with their money',
  description:
    'For each action, whether it is open to the caller and, if not, the reason as a stable code. It depends on the customer record, its status, whether identity checks have passed and whether a second factor is set up. A user without a customer record, such as a member of staff, gets every action refused with CUSTOMER_REQUIRED. The interface uses this to explain a disabled button. Every write checks again, so this is a hint and never the gate.',
  tag: 'Account',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'Every action and whether it is open.',
      body: z.object({
        capabilities: capabilitiesSchema,
      }),
    },
  },
})

export const revokeOtherSessionsContract = defineContract({
  operationId: 'revokeOtherSessions',
  method: 'POST',
  path: '/api/v1/me/sessions/revoke-others',
  summary: 'Sign out every other session of the caller',
  description:
    'Ends all sessions of the user except the one making the request. Use it after a lost device or a suspected takeover.',
  tag: 'Account',
  auth: 'session',
  permission: null,
  stepUp: 'security:change',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The other sessions have ended.',
      body: z.object({
        revoked: z
          .int()
          .min(0)
          .meta({ description: 'How many sessions were ended.' }),
      }),
    },
  },
})
