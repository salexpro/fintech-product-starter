import 'server-only'

import { z } from 'zod'

import { PERSONA_KEYS } from '~domain/demo/personas'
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
    'Demo mode only. Signs the caller in as the person named, with a session like the one the sign-in form and the second factor give. A session the caller already has ends first. It takes the short name and nothing else: the credentials stay on the server.',
  tag: 'Demo',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 60 },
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
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        'The demo people are not there, as for a moment during the nightly reset.',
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
