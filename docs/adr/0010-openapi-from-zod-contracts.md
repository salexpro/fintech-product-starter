# 0010: OpenAPI from zod contracts, with a drift gate

Status: accepted

Date: 2026-11-29

## Context

An API has three descriptions that should say the same thing: what the
server enforces, what the documentation promises, and what the client's
types assume. Kept by hand they drift. A field is renamed on the server
and the client finds out in production. A route loses its auth check in
a refactor and nothing notices.

The usual fixes each cover one gap. A hand-written OpenAPI file drifts
from the code. Types generated from the database say nothing about
auth. A shared types package covers shapes and not behaviour.

## Decision

Each route has one **contract**, a plain object in
`src/server/http/contracts`. It holds the operation id, method, path,
zod schemas for the request and the responses, and what the route
needs: `auth`, `permission`, `stepUp`, `idempotent` and `rateLimit`.
Every setting is written out, including the ones that are off.

Everything else is derived from it.

- **Run time.** `defineRoute(contract)(handler)` enforces the contract
  in one order: auth, rate limit, the request, idempotency replay,
  step-up, then the handler. The handler's answer is checked against
  the response schema too. Errors are problem documents (RFC 9457) with
  a stable `code`.
- **The document.** `pnpm api:generate` builds `openapi/openapi.json`
  from the contracts with zod-openapi. The problem responses of each
  operation are worked out from its settings, so the reference lists
  what the route can really answer.
- **The client.** The same run writes three files in `src/lib/api`:
  `schema.gen.ts` (types, from openapi-typescript),
  `step-up-routes.gen.ts` (which routes need which scope, keyed on the
  API's paths) and `operations.gen.ts` (every operation id with its
  settings). The client is openapi-fetch with openapi-react-query.
- **All four files are committed.** A change to the API shows up in
  the diff of the pull request that makes it.
- **The drift gate.** `pnpm api:check` generates in memory and fails
  when any file differs. CI runs it as the `api-drift` job.
- **No route without a contract.** A test walks `src/app/api`. Every
  handler has to be built by `defineRoute`, for the method it is
  exported as and the path it sits at. Every contract has to have a
  route. The routes that are exempt are listed by name with a reason,
  and none of them may be under `v1` or `ops/v1`.
- **Contracts, allowlist and behaviour agree.** Another test calls each
  route that names a step-up scope and checks that it challenges for
  that scope, that the generated allowlist says the same, and that a
  grant for any other scope does not open it.

## Consequences

- A new route is a contract, a handler and one command. The types, the
  document and the allowlist follow.
- An idempotent operation needs its `Idempotency-Key` by type. A call
  without it does not compile.
- A route that is renamed or loses its step-up scope breaks the build
  in the client, where the allowlist is used, instead of going
  unguarded.
- The contract is the limit of what a handler can express. A response
  the schema does not describe cannot be sent, which is the point and
  is sometimes in the way.
- Generated files are noisy in a diff. They are also the only place a
  reviewer sees the API change as the client will see it.
- The Better Auth endpoints under `/api/auth` are outside all of this.
  The library owns their contract.
- The committed document is also what the check for breaking changes
  compares with the base branch
  ([changing a route](../api.md#changing-a-route)).
