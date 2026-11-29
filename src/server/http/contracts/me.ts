import 'server-only'

import { z } from 'zod'

import { CREDENTIAL_KINDS } from '~server/auth/adapter'

import { defineContract } from '../contract'
import { permissionSchema, roleSchema, userSchema } from './shared'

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
