// Builds the OpenAPI document from the route contracts. Used by
// generate.ts. It reads nothing but the contracts, so the document
// cannot say anything the routes do not enforce.
import { z } from 'zod'
import { createDocument, type ZodOpenApiPathsObject } from 'zod-openapi'

import { IDEMPOTENCY_KEY_PATTERN } from '~domain/idempotency/key'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { PROBLEM_CONTENT_TYPE } from '~lib/api/problem'
import { SESSION_COOKIE_NAMES } from '~lib/auth/session-cookie'
import { siteConfig } from '~lib/site'
import { problemsOf, type RouteContract } from '~server/http/contract'
import { problemSchema } from '~server/http/contracts/shared'

const SESSION_SCHEME = 'session'
const CRON_SCHEME = 'cron'
const API_KEY_SCHEME = 'apiKey'

/** Which security scheme an operation asks for, if any. */
function securityOf(contract: RouteContract) {
  if (contract.auth === 'session') return [{ [SESSION_SCHEME]: [] }]
  if (contract.auth === 'cron') return [{ [CRON_SCHEME]: [] }]
  if (contract.auth === 'api_key') return [{ [API_KEY_SCHEME]: [] }]
  return []
}

const idempotencyHeader = z.object({
  [IDEMPOTENCY_KEY_HEADER]: z.string().regex(IDEMPOTENCY_KEY_PATTERN).meta({
    description:
      'A version 4 or version 7 UUID made by the client for this request. Sending the same request again with the same key returns the first result instead of running the work twice.',
  }),
})

function problemResponses(contract: RouteContract) {
  const byStatus = new Map<number, string[]>()
  for (const { status, code, description } of problemsOf(contract)) {
    byStatus.set(status, [
      ...(byStatus.get(status) ?? []),
      `\`${code}\`: ${description}`,
    ])
  }
  return Object.fromEntries(
    [...byStatus].map(([status, lines]) => [
      String(status),
      {
        description: lines.join('\n\n'),
        content: { [PROBLEM_CONTENT_TYPE]: { schema: problemSchema } },
      },
    ])
  )
}

function operation(contract: RouteContract) {
  const { request } = contract
  return {
    operationId: contract.operationId,
    summary: contract.summary,
    ...(contract.description ? { description: contract.description } : {}),
    tags: [contract.tag],
    security: securityOf(contract),
    requestParams: {
      ...(request.params ? { path: request.params } : {}),
      ...(request.query ? { query: request.query } : {}),
      ...(contract.idempotent ? { header: idempotencyHeader } : {}),
    },
    ...(request.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: request.body } },
          },
        }
      : {}),
    responses: {
      ...Object.fromEntries(
        Object.entries(contract.responses).map(([status, response]) => [
          status,
          {
            description: response.description,
            content: { 'application/json': { schema: response.body } },
          },
        ])
      ),
      ...problemResponses(contract),
    },
    // What defineRoute enforces for this operation, for tools and
    // readers. The client's allowlists are generated from the same
    // contracts, not from these fields.
    ...(contract.permission ? { 'x-permission': contract.permission } : {}),
    ...(contract.stepUp ? { 'x-step-up': contract.stepUp } : {}),
    ...(contract.idempotent ? { 'x-idempotent': true } : {}),
    ...(contract.rateLimit ? { 'x-rate-limit': contract.rateLimit } : {}),
  }
}

export function buildOpenApiDocument(contracts: readonly RouteContract[]) {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const contract of contracts) {
    const method = contract.method.toLowerCase()
    paths[contract.path] ??= {}
    if (paths[contract.path][method]) {
      throw new Error(`Two contracts for ${contract.method} ${contract.path}`)
    }
    paths[contract.path][method] = operation(contract)
  }

  const ids = contracts.map((contract) => contract.operationId)
  const repeated = ids.find((id, index) => ids.indexOf(id) !== index)
  if (repeated) throw new Error(`Two contracts are named ${repeated}`)

  const tags = [...new Set(contracts.map((contract) => contract.tag))]

  return createDocument({
    openapi: '3.1.0',
    info: {
      title: `${siteConfig.brand} API`,
      version: siteConfig.version,
      description:
        'Generated from the route contracts in src/server/http/contracts. Errors are problem documents (RFC 9457) with a stable `code`.',
    },
    tags: tags.map((name) => ({ name })),
    paths: paths as ZodOpenApiPathsObject,
    components: {
      securitySchemes: {
        [SESSION_SCHEME]: {
          type: 'apiKey',
          in: 'cookie',
          name: SESSION_COOKIE_NAMES[1],
          description:
            'The session cookie set at sign-in. On HTTPS its name carries the __Secure- prefix.',
        },
        [CRON_SCHEME]: {
          type: 'http',
          scheme: 'bearer',
          description:
            "For schedulers only: the deployment's CRON_SECRET as a bearer token. A deployment without the secret answers 503 on these routes.",
        },
        [API_KEY_SCHEME]: {
          type: 'http',
          scheme: 'bearer',
          description:
            'For the partner API only: an API key made in the ops console, as a bearer token. It opens no other route, and no session opens a partner route.',
        },
      },
    },
  })
}
