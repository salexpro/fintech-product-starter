import 'server-only'

import { z } from 'zod'

import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import { PERSONA_KEYS } from '~domain/demo/personas'
import {
  TOUR_AMOUNT,
  TOUR_OBSTACLES,
  TOUR_STAGES,
  TOUR_STEPS,
} from '~domain/demo/tour'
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
    'Demo mode only. Signs the caller in as the person named, with a session like the one the sign-in form and the second factor give. The session the caller had ends a few seconds after the new one exists, so that what the page before still asks is answered. It takes the short name and nothing else: the credentials stay on the server. The tour signs a visitor in twice, and an office shares one address, so one address can do it 20 times a minute.',
  tag: 'Demo',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 60 },
  // Better Auth makes the session on a connection of its own, and the
  // top-up commits before the first page reads the balance
  transaction: 'own',
  request: {
    body: z.strictObject({ persona: personaKey }),
  },
  responses: {
    200: {
      description: 'Signed in. The response sets the session cookie.',
      body: z.object({
        persona: personaKey,
        name: z.string(),
        signedInAt: z.iso.datetime().meta({
          description:
            "By the server's clock. A tour that starts here follows the payments made after it.",
        }),
      }),
    },
  },
  problems: [
    fromAnotherSite,
    notTheDemo,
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

export const getDemoTourContract = defineContract({
  operationId: 'getDemoTour',
  method: 'GET',
  path: '/api/demo/tour',
  summary: "How far this browser's tour is",
  description:
    "Demo mode only. Whether a tour is on in the caller's browser, and how far the payment it follows is: the first one this browser made since the start that a check stopped. The browser is known by the signed cookie it got when it signed in, so nobody is shown another visitor's payment. While background work moves the payment, asking keeps it moving.",
  tag: 'Demo',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  // The bar asks every two seconds while the payment moves
  rateLimit: { limit: 300, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The tour, or null when none is on.',
      body: z.object({
        tour: z
          .object({
            payment: z
              .object({
                transferId: z.uuid(),
                holdId: z.uuid().nullable().meta({
                  description: 'The hold that stopped it, or null.',
                }),
                stage: z.enum(TOUR_STAGES),
                toExchange: z.boolean().meta({
                  description:
                    'Whether an exchange receives it, which has to be told who pays.',
                }),
                twoPeople: z.boolean().meta({
                  description:
                    'Whether it is large enough that two people decide.',
                }),
                request: z
                  .object({
                    approvalId: z.uuid(),
                    askedBy: personaKey.nullable(),
                  })
                  .nullable()
                  .meta({
                    description: 'The open request for the second person.',
                  }),
                changedAt: z.iso.datetime().meta({
                  description: 'When it last moved.',
                }),
                late: z.boolean().meta({
                  description:
                    'Whether background work should have moved it by now.',
                }),
              })
              .nullable(),
            viewer: personaKey.nullable().meta({
              description:
                'The demo person who is signed in, or null for anyone else.',
            }),
            reached: z.enum(TOUR_STEPS).meta({
              description: 'The furthest step the visitor has opened.',
            }),
            paused: z.boolean().meta({
              description:
                'Whether somebody has paused the work the payment waits for: with the emergency stop, or for that kind of event alone.',
            }),
            obstacle: z
              .enum(TOUR_OBSTACLES)
              .nullable()
              .meta({
                description: `What keeps Jordan from sending the ${TOUR_AMOUNT} ACUSD of the tour. \`balance\` is less than that, and signing in as Jordan adds some. \`limit\` is that this browser has sent as much as Jordan may. Null when nothing does, and when sending is not next.`,
              }),
          })
          .nullable(),
      }),
    },
  },
  problems: [notTheDemo],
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
        used: z.boolean().meta({
          description:
            'Whether this session has used this code. A code works once, so the next one is needed.',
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
  description: `Demo mode only. Makes a new customer with a made-up name and no verified identity, and signs the caller in as them, ready for onboarding at ${VISITOR_START_PATH}. A session the caller already has ends a few seconds later. It takes no body. An address can start ${VISITORS_PER_ADDRESS_PER_DAY} a day, and the demo takes ${VISITORS_PER_DAY} a day. They are gone at the nightly reset.`,
  tag: 'Demo',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 60 },
  // The new customer commits before Better Auth can sign them in
  transaction: 'own',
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
        "The demo is being set up: its database is not marked as the demo's yet. Or the nightly reset took the new customer away in the same moment.",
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

export const continueAsDemoVisitorContract = defineContract({
  operationId: 'continueAsDemoVisitor',
  method: 'POST',
  path: '/api/demo/visitors/continue',
  summary: 'Go on as a new customer this browser started before',
  description:
    'Demo mode only. Signs the caller in again as a customer they started with `POST /api/demo/visitors`, after they went on as somebody else. The browser is known by the signed cookie it got then, and the id only says which of its own customers it means: from any other browser the answer is 404. Nobody new is made, so it does not count as a start. A session the caller already has ends a few seconds later. After the nightly reset there is nobody to come back to.',
  tag: 'Demo',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  // As for a demo person: it is part of the same going back and forth
  rateLimit: { limit: 20, windowSeconds: 60 },
  // Better Auth makes the session on a connection of its own
  transaction: 'own',
  request: {
    body: z.strictObject({
      visitor: z.string().max(64).meta({ description: 'Their user id.' }),
    }),
  },
  responses: {
    200: {
      description: 'Signed in. The response sets the session cookie.',
      body: z.object({ name: z.string() }),
    },
  },
  problems: [
    fromAnotherSite,
    {
      ...notTheDemo,
      description:
        'This deployment is not the demo, or this browser did not start that customer since the last reset.',
    },
    {
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        'The nightly reset took the customer away in the same moment.',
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
  // Better Auth starts the setup on a connection of its own
  transaction: 'own',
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
        "The demo is being set up: its database is not marked as the demo's yet. Or the nightly reset took the new customer away in the same moment.",
    },
  ],
})
