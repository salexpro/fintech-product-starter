import 'server-only'

import { z } from 'zod'

import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import { PERSONA_KEYS } from '~domain/demo/personas'
import {
  DEMO_ERROR_CODES,
  VISITOR_START_PATH,
  VISITORS_PER_ADDRESS_PER_DAY,
  VISITORS_PER_DAY,
} from '~domain/demo/visitors'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'

/**
 * The routes of the public demo (docs/demo.md). Each one exists in demo
 * mode only: anywhere else it answers 404 before it reads anything
 * (src/server/demo/route-guard.ts).
 */

const notTheDemo: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: 'This deployment is not the demo.',
}

const fromAnotherSite: RouteProblem = {
  status: 403,
  code: API_ERROR_CODES.cross_site_request,
  description: 'A browser sent this from another site.',
}

const personaKey = z.enum(PERSONA_KEYS).meta({
  description: 'The short name of a demo person.',
})

export const signInAsPersonaContract = defineContract({
  operationId: 'signInAsPersona',
  method: 'POST',
  path: '/api/demo/sign-in',
  summary: 'Sign in as one of the demo people',
  description:
    'Demo mode only. Signs the caller in as the person named, with a session like the one the sign-in form and the second factor give. The session the caller had ends once the new one exists. It takes the short name and nothing else: the credentials stay on the server. Three a minute from one address: a person picks someone once.',
  tag: 'Demo',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 3, windowSeconds: 60 },
  request: {
    body: z.strictObject({ persona: personaKey }),
  },
  responses: {
    200: {
      description: 'Signed in. The response sets the session cookie.',
      body: z.object({ persona: personaKey, name: z.string() }),
    },
  },
  problems: [
    fromAnotherSite,
    notTheDemo,
    {
      status: 429,
      code: DEMO_ERROR_CODES.persona_busy,
      description:
        "The person's sign-in is paused for a few minutes. `Retry-After` says when to try again.",
    },
    {
      status: 409,
      code: DEMO_ERROR_CODES.persona_unavailable,
      description:
        'The person is not as the demo set them up, so the demo cannot sign in as them until it starts fresh.',
    },
    {
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        'The demo people are not there, as for a moment during the nightly reset.',
    },
    {
      status: 409,
      code: API_ERROR_CODES.demo_database_not_marked,
      description:
        'The database holds people the demo did not make, as a former demo database that serves a product does, so the demo signs nobody in and adds nobody.',
    },
  ],
})

export const getDemoAuthenticatorContract = defineContract({
  operationId: 'getDemoAuthenticator',
  method: 'GET',
  path: '/api/demo/authenticator',
  summary: "The code the demo person's authenticator app shows now",
  description:
    'Demo mode only. For a demo person with an authenticator app: the six-digit code their app would show at this moment, and how long it lasts, so a visitor can try a step-up without an app of their own. Never the secret, and only for the person signed in.',
  tag: 'Demo',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  // The personas are shared by every visitor, and so is this count
  rateLimit: { limit: 300, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The code of this moment.',
      body: z.object({
        code: z.string().regex(/^\d{6}$/),
        secondsLeft: z.number().int().min(1).meta({
          description: 'Whole seconds until the next code.',
        }),
        period: z.number().int().meta({
          description: 'How long each code is shown, in seconds.',
        }),
      }),
    },
  },
  problems: [
    {
      ...notTheDemo,
      description:
        'This deployment is not the demo, or the caller is not a demo person with an authenticator app.',
    },
  ],
})

export const startDemoVisitorContract = defineContract({
  operationId: 'startDemoVisitor',
  method: 'POST',
  path: '/api/demo/visitors',
  summary: 'Start the demo as a new customer',
  description: `Demo mode only. Makes a new customer with a made-up name and no verified identity, and signs the caller in as them, ready for onboarding at ${VISITOR_START_PATH}. A session the caller already has ends first. It takes no body. An address can start ${VISITORS_PER_ADDRESS_PER_DAY} a day, and the demo takes ${VISITORS_PER_DAY} a day. They are gone at the nightly reset.`,
  tag: 'Demo',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 60 },
  request: {},
  responses: {
    201: {
      description:
        'Started and signed in. The response sets the session cookie.',
      body: z.object({ name: z.string() }),
    },
  },
  problems: [
    fromAnotherSite,
    notTheDemo,
    {
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        "The demo is being set up: its database is not marked as the demo's yet.",
    },
    {
      status: 429,
      code: DEMO_ERROR_CODES.visitor_limit,
      description:
        'This address started as many new customers as it can today.',
    },
    {
      status: 429,
      code: DEMO_ERROR_CODES.visitors_full,
      description: 'The demo took as many new customers as it can today.',
    },
    {
      status: 409,
      code: API_ERROR_CODES.demo_database_not_marked,
      description:
        'The database holds people the demo did not make, as a former demo database that serves a product does, so the demo signs nobody in and adds nobody.',
    },
  ],
})

export const startDemoAuthenticatorSetupContract = defineContract({
  operationId: 'startDemoAuthenticatorSetup',
  method: 'POST',
  path: '/api/demo/authenticator/setup',
  summary: 'Start setting up an authenticator app, as a new customer',
  description:
    'Demo mode only, for a visitor who started as a new customer. Better Auth starts the setup only with the password, which such a visitor never sees: the server gives it. The answer is the address for the QR code and the same secret as text, for the visitor to add to their own app; the code from that app confirms the setup through the usual endpoint. The demo people keep their sign-in as it is.',
  tag: 'Demo',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 600 },
  request: {},
  responses: {
    200: {
      description: 'Started. Show the secret, then confirm it with a code.',
      body: z.object({
        uri: z.string().meta({
          description: 'The otpauth:// address, for the QR code.',
        }),
        manualKey: z.string().meta({
          description: 'The same secret as text, for typing into an app.',
        }),
      }),
    },
  },
  problems: [
    fromAnotherSite,
    {
      ...notTheDemo,
      description:
        'This deployment is not the demo, or the caller did not start as a new customer.',
    },
    {
      status: 403,
      code: DEMO_LIMIT_CODES.person_fixed,
      description:
        'The caller is one of the demo people, whose sign-in stays as it is.',
    },
    {
      status: 429,
      code: DEMO_ERROR_CODES.setup_limit,
      description:
        'This new customer started setting up an app as often as one can. Each start checks a password, which the demo bounds per visitor.',
    },
    {
      status: 409,
      code: DEMO_ERROR_CODES.setup_unavailable,
      description:
        'An authenticator app is set up already, or this customer started before the demo could set one up.',
    },
    {
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        "The demo is being set up: its database is not marked as the demo's yet.",
    },
  ],
})
