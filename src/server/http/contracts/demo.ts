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
