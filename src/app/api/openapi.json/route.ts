import { getOpenApiContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

import document from '../../../../openapi/openapi.json'

// The committed document, as generated from the contracts. `pnpm
// api:check` fails when it is out of date, so what this serves is what
// the routes do.
export const GET = defineRoute(getOpenApiContract)(async () => ({
  status: 200,
  body: document,
  headers: { 'cache-control': 'public, max-age=300' },
}))
