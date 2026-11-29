import 'server-only'

import { z } from 'zod'

import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'

import { defineContract } from '../contract'
import { stepUpMethodSchema, stepUpScopeSchema } from './shared'

export const listStepUpMethodsContract = defineContract({
  operationId: 'listStepUpMethods',
  method: 'GET',
  path: '/api/v1/step-up/methods',
  summary: 'The ways the caller can verify right now',
  description:
    'An empty list means the caller has no second factor yet and has to set one up first.',
  tag: 'Step-up',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The methods, in the order to offer them.',
      body: z.object({ methods: z.array(stepUpMethodSchema) }),
    },
  },
})

export const verifyStepUpContract = defineContract({
  operationId: 'verifyStepUp',
  method: 'POST',
  path: '/api/v1/step-up/verify',
  summary: 'Prove a second factor and get a grant for one scope',
  description:
    'On success the server stores a grant for the scope, tied to this session. The response says when it expires, and holds nothing that could be replayed: the grant itself never leaves the server. Send the protected request again afterwards.',
  tag: 'Step-up',
  auth: 'session',
  permission: null,
  stepUp: null,
  // Each proof makes one grant, so a key would add nothing: a code that
  // is sent twice is refused the second time.
  idempotent: false,
  resource: null,
  // Per user. Tight, because every try is a guess at a six-digit code.
  rateLimit: { limit: 10, windowSeconds: 600 },
  request: {
    body: z.discriminatedUnion('method', [
      z.object({
        scope: stepUpScopeSchema,
        method: z.literal('totp'),
        code: z
          .string()
          .regex(/^\d{6}$/, { error: 'Enter the 6-digit code' })
          .meta({ description: 'The code the authenticator app shows.' }),
      }),
      z.object({
        scope: stepUpScopeSchema,
        method: z.literal('provider').meta({
          description:
            'The identity provider checked the factor on its own screen.',
        }),
      }),
    ]),
  },
  responses: {
    200: {
      description: 'Verified. A grant for the scope is in place.',
      body: z.object({
        scope: stepUpScopeSchema,
        method: stepUpMethodSchema,
        expiresAt: z.iso.datetime(),
        singleUse: z.boolean().meta({
          description: 'Whether the grant is spent by the first write.',
        }),
      }),
    },
  },
  problems: [
    {
      status: 400,
      code: STEP_UP_ERROR_CODES.not_supported,
      description:
        'This credential cannot verify, such as an API key, or the provider does not offer this method.',
    },
    {
      status: 409,
      code: STEP_UP_ERROR_CODES.not_enrolled,
      description: 'The caller has no second factor of this kind.',
    },
    {
      status: 422,
      code: STEP_UP_ERROR_CODES.failed,
      description: 'The code is wrong, expired or was already used.',
    },
  ],
})
