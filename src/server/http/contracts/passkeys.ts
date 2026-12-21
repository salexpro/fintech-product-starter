import 'server-only'

import { z } from 'zod'

import {
  MAX_PASSKEYS,
  PASSKEY_ERROR_CODES,
  PASSKEY_NAME_MAX,
} from '~domain/passkeys/passkey'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'

// The shapes WebAuthn gives and takes, as JSON:
// https://www.w3.org/TR/webauthn-3/#sctn-parseCreationOptionsFromJSON

/** Bytes as text. A credential id is at most 1023 bytes. */
const base64url = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/, { error: 'Not base64url' })
const credentialId = base64url(1364)

const transportSchema = z.enum([
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
])

const credentialDescriptorSchema = z.object({
  id: z.string(),
  type: z.literal('public-key'),
  transports: z.array(transportSchema).optional(),
})

/** What the browser needs to make a passkey. */
export const passkeyCreationOptionsSchema = z
  .object({
    challenge: z.string(),
    rp: z.object({ id: z.string(), name: z.string() }),
    user: z.object({
      id: z.string(),
      name: z.string(),
      displayName: z.string(),
    }),
    pubKeyCredParams: z.array(
      z.object({ type: z.literal('public-key'), alg: z.int() })
    ),
    timeout: z.int(),
    attestation: z.literal('none'),
    excludeCredentials: z.array(credentialDescriptorSchema),
    authenticatorSelection: z.object({
      residentKey: z.literal('required'),
      requireResidentKey: z.literal(true),
      userVerification: z.literal('required'),
    }),
  })
  .meta({
    id: 'PasskeyCreationOptions',
    description:
      'What navigator.credentials.create takes, as JSON. Bytes are base64url.',
  })

/** What the browser needs to answer with a passkey. */
export const passkeyRequestOptionsSchema = z
  .object({
    challenge: z.string(),
    rpId: z.string(),
    timeout: z.int(),
    userVerification: z.literal('required'),
    allowCredentials: z.array(credentialDescriptorSchema),
  })
  .meta({
    id: 'PasskeyRequestOptions',
    description:
      'What navigator.credentials.get takes, as JSON. Bytes are base64url.',
  })

/** What the browser answers for a new passkey. */
const registrationResponseSchema = z
  .object({
    id: credentialId,
    rawId: credentialId,
    type: z.literal('public-key'),
    response: z.object({
      clientDataJSON: base64url(8_192),
      attestationObject: base64url(32_768),
      transports: z
        .array(z.string().max(32))
        .max(16)
        .optional()
        .meta({ description: 'Values the server does not know are dropped.' }),
    }),
  })
  .meta({ id: 'PasskeyRegistration' })

/** What the browser answers with a passkey it holds. */
export const passkeyAssertionSchema = z
  .object({
    id: credentialId,
    rawId: credentialId,
    type: z.literal('public-key'),
    response: z.object({
      clientDataJSON: base64url(8_192),
      authenticatorData: base64url(8_192),
      signature: base64url(4_096),
      userHandle: base64url(128).optional(),
    }),
  })
  .meta({ id: 'PasskeyAssertion' })

const passkeySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    synced: z.boolean().meta({
      description:
        'Whether it is kept in an account that syncs it between devices.',
    }),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'Passkey', description: "One of the caller's passkeys." })

const passkeyParams = z.object({ passkeyId: z.uuid() })

const notOfferedProblem = {
  status: 400,
  code: STEP_UP_ERROR_CODES.not_supported,
  description: 'The identity provider keeps passkeys on its own side.',
} as const

const notFoundProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: 'The caller has no passkey with this id.',
} as const

const limitProblem = {
  status: 409,
  code: PASSKEY_ERROR_CODES.limit_reached,
  description: `The caller has ${MAX_PASSKEYS} passkeys, which is the most one person can have.`,
} as const

const shared = {
  tag: 'Account',
  auth: 'session',
  permission: null,
  resource: null,
} as const

export const listPasskeysContract = defineContract({
  ...shared,
  operationId: 'listPasskeys',
  method: 'GET',
  path: '/api/v1/me/passkeys',
  summary: "The caller's passkeys",
  description:
    'Oldest first. A name and when it was added, and nothing of the key.',
  stepUp: null,
  idempotent: false,
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The passkeys.',
      body: z.object({ passkeys: z.array(passkeySchema) }),
    },
  },
  problems: [notOfferedProblem],
})

export const startPasskeyEnrolmentContract = defineContract({
  ...shared,
  operationId: 'startPasskeyEnrolment',
  method: 'POST',
  path: '/api/v1/me/passkeys/options',
  summary: 'Start adding a passkey',
  description:
    'Answers with what the browser needs to make one. The challenge in it is good for five minutes, for this session, and for one passkey. The caller needs a confirmed authenticator app first. Nothing is started while the step-up kill switch is on: a passkey added without a check would outlive the outage.',
  stepUp: 'passkey:add',
  idempotent: true,
  rateLimit: { limit: 10, windowSeconds: 600 },
  request: {},
  responses: {
    200: {
      description: 'The options for the browser.',
      body: z.object({
        challengeId: z.uuid(),
        expiresAt: z.iso.datetime(),
        options: passkeyCreationOptionsSchema,
      }),
    },
  },
  problems: [
    notOfferedProblem,
    {
      status: 409,
      code: STEP_UP_ERROR_CODES.not_enrolled,
      description: 'The caller has no authenticator app yet.',
    },
    limitProblem,
    {
      status: 409,
      code: PASSKEY_ERROR_CODES.enrolment_off,
      description: 'The step-up kill switch is on.',
    },
  ],
})

export const addPasskeyContract = defineContract({
  ...shared,
  operationId: 'addPasskey',
  method: 'POST',
  path: '/api/v1/me/passkeys',
  summary: 'Add the passkey the browser made',
  description:
    'Needs no code of its own: it needs the challenge the code paid for. The challenge is used up by the try, whether it succeeds or not. The passkey gets the name of its provider when that is known, and can be renamed.',
  stepUp: null,
  idempotent: true,
  rateLimit: { limit: 10, windowSeconds: 600 },
  request: {
    body: z.object({
      challengeId: z.uuid(),
      response: registrationResponseSchema,
    }),
  },
  responses: {
    201: {
      description: 'The passkey, ready to use.',
      body: z.object({ passkey: passkeySchema }),
    },
  },
  problems: [
    notOfferedProblem,
    limitProblem,
    {
      status: 409,
      code: PASSKEY_ERROR_CODES.already_added,
      description: 'This passkey was added before.',
    },
    {
      status: 422,
      code: PASSKEY_ERROR_CODES.not_verified,
      description:
        'The answer does not hold, or its challenge was used, has expired or belongs to another session.',
    },
  ],
})

export const renamePasskeyContract = defineContract({
  ...shared,
  operationId: 'renamePasskey',
  method: 'PATCH',
  path: '/api/v1/me/passkeys/{passkeyId}',
  summary: 'Rename a passkey',
  stepUp: null,
  idempotent: true,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: passkeyParams,
    body: z.object({
      name: z
        .string()
        .trim()
        .min(1, { error: 'Enter a name' })
        .max(PASSKEY_NAME_MAX, {
          error: `Use at most ${PASSKEY_NAME_MAX} characters`,
        }),
    }),
  },
  responses: {
    200: {
      description: 'The passkey, with its new name.',
      body: z.object({ passkey: passkeySchema }),
    },
  },
  problems: [notOfferedProblem, notFoundProblem],
})

export const removePasskeyContract = defineContract({
  ...shared,
  operationId: 'removePasskey',
  method: 'POST',
  path: '/api/v1/me/passkeys/{passkeyId}/remove',
  summary: 'Remove a passkey',
  description:
    'It stops working at once, for signing in and for step-up. The device still holds it, and only its owner can delete it there. Sessions it opened stay open: sign them out with revokeOtherSessions.',
  stepUp: 'security:change',
  idempotent: true,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: { params: passkeyParams },
  responses: {
    200: {
      description: 'The passkey that was removed.',
      body: z.object({ passkey: passkeySchema }),
    },
  },
  problems: [notOfferedProblem, notFoundProblem],
})
