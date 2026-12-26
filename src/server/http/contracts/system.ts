import 'server-only'

import { z } from 'zod'

import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'

export const getHealthContract = defineContract({
  operationId: 'getHealth',
  method: 'GET',
  path: '/api/health',
  summary: 'Whether the app can serve requests',
  description:
    'Answers 200 when the app is up and, if it has a database, can reach it. A deployment without a database reports `not_configured` and is healthy. One that keeps its ledger in a database apart has to reach that as well, within two seconds.',
  tag: 'System',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {},
  responses: {
    200: {
      description: 'The app is healthy.',
      body: z.object({
        status: z.literal('ok'),
        database: z.enum(['ok', 'not_configured']),
        ledger: z.literal('ok').optional().meta({
          description:
            'Only from a deployment whose ledger has a database of its own.',
        }),
      }),
    },
  },
  problems: [
    {
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        'The database is configured and cannot be reached, or that of the ledger does not answer. Then `ledger` is `unreachable`.',
    },
  ],
})

export const getVersionContract = defineContract({
  operationId: 'getVersion',
  method: 'GET',
  path: '/api/version',
  summary: 'The release and commit that is running',
  tag: 'System',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {},
  responses: {
    200: {
      description: 'What is deployed.',
      body: z.object({
        name: z.string(),
        version: z.string(),
        commit: z.string().nullable().meta({
          description: 'The git commit of the build, when the host reports it.',
        }),
        demo: z.boolean().meta({
          description:
            'Whether this deployment is the public demo, with simulated money and market data and the demo people to sign in as.',
        }),
      }),
    },
  },
})

export const getOpenApiContract = defineContract({
  operationId: 'getOpenApi',
  method: 'GET',
  path: '/api/openapi.json',
  summary: 'This API as an OpenAPI 3.1 document',
  tag: 'System',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: null,
  request: {},
  responses: {
    200: {
      description: 'The document the typed client is generated from.',
      body: z.looseObject({
        openapi: z.string(),
        info: z.looseObject({ title: z.string(), version: z.string() }),
        paths: z.record(z.string(), z.unknown()),
      }),
    },
  },
})
