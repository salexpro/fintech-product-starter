# The API

Every route under `src/app/api` is built from a **contract**, which says what it
takes, what it answers and what it needs. `defineRoute` enforces it. The OpenAPI
document ([`openapi/openapi.json`](../openapi/openapi.json), served at
`/api/openapi.json`) and the typed client are generated from the same contracts,
and CI fails when they fall behind
([why](adr/0010-openapi-from-zod-contracts.md)).

## What a request goes through

| Step           | What happens                                                              | Fails with              |
| -------------- | ------------------------------------------------------------------------- | ----------------------- |
| 1. Auth        | The session is read. The caller's roles must hold the route's permission  | 401, 403                |
| 2. Rate limit  | One request is counted for this caller and operation                      | 429 with `Retry-After`  |
| 3. The request | Path, query and body are checked against the contract                     | 400, 413, 415, 422      |
| 4. Replay      | A finished request with the same `Idempotency-Key` gets its stored answer | 409 on a conflict       |
| 5. Step-up     | A grant that covers the request must exist. A single-use one is spent     | 403 `STEP_UP_REQUIRED`  |
| 6. The handler | Runs. Its answer is checked against the contract too                      | What the handler throws |

Steps 4 to 6 share one database transaction: the idempotency record, the grant,
the handler's writes and its audit rows commit together or not at all.

- **Replay comes before step-up on purpose.** A retry of a request that already
  succeeded gets its answer, although its grant is spent.
- **The session is read again once the body is there.** A body can be held back
  for minutes, and one whose session ended meanwhile is refused with 401.
- **A console route** (`/api/ops/`) takes only a session: 403
  `OPS_SESSION_REQUIRED` for anything else. Staff who
  [recovered](auth/recovery.md) their own account can change nothing for a day
  but freeze an account: 403 `RECOVERY_HOLD`.

### Pages ask routes too

A page of the console, and the lists of transfers and orders in the app, call
their GET routes in the same process with the viewer's cookies (`asks` in
`src/server/pages/ask.ts`). Every step above runs, and the request counts
against the same rate limit. The other pages of the app read through the
functions behind the routes and count against none. A refusal is left out and
the screen asks for itself, and any other failure is logged as
`page.seed.failed` ([ADR 0028](adr/0028-a-page-brings-its-data.md)).

## Errors

Errors are problem documents (RFC 9457), sent as `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Forbidden",
  "status": 403,
  "code": "STEP_UP_REQUIRED",
  "detail": "Verify it is you to change a role.",
  "requestId": "4f1c2a9e-0b6d-4e55-9c1f-6a3d2b7e8f90",
  "scope": "ops:role:assign"
}
```

Branch on `code`, which is stable. `detail` is written for people and may
change. `requestId` is also the `x-request-id` header and the `request_id` of
every audit row the request wrote. A validation error carries `errors`, a list
of `{ path, message }`, and a payment there is no room for carries `room`
([limits](limits.md#when-there-is-no-room)). The codes are in
`src/lib/api/problem.ts`, and the API reference lists them per operation.

A handler refuses by throwing `ApiProblem`. Anything else that is thrown is a
500 with no detail, and the detail is in the log under the request id.

## Adding a route

### 1. Write the contract

`src/server/http/contracts/notes.ts`, for a `POST /api/v1/notes`:

```ts
import 'server-only'

import { z } from 'zod'

import { defineContract } from '../contract'

export const createNoteContract = defineContract({
  operationId: 'createNote',
  method: 'POST',
  path: '/api/v1/notes',
  summary: 'Store a note',
  tag: 'Notes',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    body: z.object({ text: z.string().min(1).max(500) }),
  },
  responses: {
    201: {
      description: 'The note was stored.',
      body: z.object({ id: z.string(), text: z.string() }),
    },
  },
})
```

Every setting is written out, including the ones that are off:

- `auth`: `session`, `public`, `cron` for a scheduler, or `api_key` for the
  partner API.
- `permission`: one from `src/domain/authz/permissions.ts`, or `null` when being
  signed in is enough.
- `stepUp`: a scope from `src/domain/step-up/policy.ts`, or `null`. A new route
  that moves money gets a scope of its own, and takes no query
  ([step-up](step-up.md)).
- `idempotent`: `true` for a write that must not happen twice. If it creates a
  record, the record keeps the key too, under a partial unique index named
  `<table>_idempotency_key`
  ([ADR 0005](adr/0005-four-layer-idempotency.md#3-a-unique-index-on-the-resource)).
  Under another name a spent key is a 500.
- `resource`: the kind of record the route creates, when that record can fail or
  be cancelled later. Then `defineRoute` also takes `{ isResourceClosed }`, the
  handler returns `resource: { type, id }`, and a replay of a success gone bad
  answers 409 `IDEMPOTENCY_RESOURCE_CLOSED`.
- `rateLimit`: a limit per caller, or `null`. Every route that needs a session
  has one.
- `transaction: 'own'`: only for a handler that goes through Better Auth, which
  works on connections of its own. The route then holds no transaction, or five
  requests at once would wait for each other's connections and stop the
  instance. Such a route takes no key and no step-up.

Add the contract to the list in `src/server/http/contracts/index.ts`.

### 2. Write the handler

`src/app/api/v1/notes/route.ts`. The folder is the path, and the export is the
method:

```ts
import { createNoteContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const POST = defineRoute(createNoteContract)(async ({
  session,
  body,
  db,
  audit,
}) => {
  const note = await saveNote(db, { owner: session.user.id, ...body })
  await audit({
    action: 'notes.note.created',
    entity: { type: 'note', id: note.id },
  })
  return { status: 201, body: note }
})
```

- **Write through `db`,** the route's transaction, and call `audit` for anything
  worth a trail.
- **Do not call a provider here.** Append an outbox event, let its handler make
  the call ([ADR 0006](adr/0006-postgres-outbox.md)), and call
  `kickBackgroundWork()`, or the customer waits for the next tick.
- **A refusal stores nothing** in an idempotent route, so the client can send
  the request again under the same key.

### Routes for customers

A session does not say that the caller is a customer: staff sign in too. So the
handler first calls one of these, with the route's `db`:

```ts
// Reading something of the customer's own, such as balances
const customer = await requireCustomer(db, session)

// A write that moves money
const customer = await requireCapability(db, session, 'withdraw')
```

- `requireCustomer` answers 403 `CUSTOMER_REQUIRED` without a customer record or
  the `customer` role. A restricted, closed or unverified customer passes, since
  reading their own history stays open to them. Taking the role away takes the
  access and not the money.
- `requireCapability` also asks the eligibility rules (`src/domain/eligibility`)
  and answers 403 with the reason, such as `IDENTITY_NOT_VERIFIED`. In a write
  it locks the customer's row until the commit
  ([the order of locks](ledger.md#the-order-of-locks)), so a freeze that lands
  at the same moment is either seen or comes after.
- List what they can answer in the contract's `problems`:
  `customerRequiredProblem`, or `...ineligibleProblems(action)`.

The interface reads the same rules from `GET /api/v1/me/capabilities`.
`ActionGate` disables the controls with the reason in a note before them, and
keeps them closed in the server's markup until the page is live, or the browser
could send the form by itself. A paused account gets no note, because the line
over every page says it.

### Rows that people act on

A member of staff reads a hold and presses Release. In between, a colleague may
have decided it. A write that was decided on an old state must not land on the
new one, so the row carries a version and the write says which one it saw:

- **The column** is `version: rowVersion()`, and the table's migration calls
  `SELECT attach_row_version('holds');`. The trigger adds one on every update,
  however it is written. Never set it yourself. A test fails for a table with
  the column and no trigger.
- **The request** carries `expectedVersion`.
- **The check** comes after the lock, or two requests with the same version
  could both pass:

  ```ts
  const [hold] = await tx
    .select()
    .from(holds)
    .where(eq(holds.id, params.holdId))
    .for('update')
  assertFresh(hold.version, body.expectedVersion)
  ```

  It throws 409 `STALE_RECORD`. List `staleRecordProblem` in the contract.

- **The interface** loads the record again on `isStaleRecord(error)` and lets
  the person look. It never sends the same request again by itself.

#### A stale row is not a business refusal

Both are a 409. `STALE_RECORD` means "you were looking at an old copy", and
reloading helps. A code of its own, such as `HOLD_DECIDED`, means "the record
does not allow this", and reloading does not. Check for a stale row first:
whoever has an old copy should be told to reload, not be refused about a state
they have not seen.

One more 409, `RECORD_BUSY`, means that another write or a payment on its way held
the same customer for longer than three seconds. Nothing was done, so send the
same request again. Without that limit a queue behind one customer takes every
connection of the small pool.

With the ledger in TigerBeetle there is a third, `LEDGER_AHEAD`: an earlier
decision moved the money and was lost before it was saved. Reload after a
minute. If it is still there, make the earlier decision again, which the message
names.

### A timeline for the customer

The transitions log is written for staff. A row holds a reason code, the detail
of the move and who made it. So a route that shows the moves to a customer
passes them through `toTimeline`, and nothing of a row reaches the customer by
itself:

```ts
const transitions = await timelineOf(db, 'transfer', transfer.id)
const timeline = toTimeline(transitions, (transition) => {
  switch (transition.toState) {
    case 'submitted':
      return { state: 'processing', title: 'Sent to the bank', tone: 'current' }
    case 'held':
      return { state: 'in_review', title: 'In review', tone: 'attention' }
    default:
      return null
  }
})
```

- **Return the public state, never `toState`.** `held`, `parked` and `rejected`
  tell a customer more than they may hear. Each flow has a test for that.
- **Return `null` for a state you do not know.** A missing entry is better than
  one that leaks.
- Steps still to come are added with the tone `upcoming`, and only while they
  are sure to come. A record in review has none.

### A line over time

Two routes give the points of a chart, `/instruments/{symbol}/history` and
`/portfolio/history`. A third keeps their rules: a `range` from
`src/domain/market/history.ts` and no dates, the last point equal to the amount
shown beside the chart, oldest first in UTC, and a problem instead of a shorter
line when a part cannot be worked out.

### 3. Generate

`pnpm api:generate` updates `openapi/openapi.json` and three files in
`src/lib/api`. Commit them with the route.

### 4. Test

`routes.test.ts` checks that every contract has a route built by `defineRoute`.
`api.integration.test.ts` calls every route as every role, and needs a sample
request for yours in its `samples` table. Then test what the route does.

## Changing a route

A client built against the old document has to keep working. On each pull
request CI compares `openapi/openapi.json` with the one on the base branch,
using [oasdiff](https://github.com/oasdiff/oasdiff). To run it here, with Docker
running:

```bash
git fetch origin
pnpm api:breaking                        # against origin/main
pnpm api:breaking --base upstream/main   # against another ref, in a fork
```

Run `pnpm api:generate` first. Adding a route, an optional parameter or a
response property passes, and a new enum value in a response passes with a
warning. Removing or retyping anything fails, and so does a new required
parameter or request property. A client is expected to ignore a property it does
not know and to have a default for an unknown value.

### Breaking a client on purpose

Declare it. The check prints a line for each breaking change. Add the line to
[`openapi/breaking-changes.txt`](../openapi/breaking-changes.txt) with your
reason after the colon:

```text
80b38ec23ba5 GET /api/v1/notes api-path-removed-without-deprecation: No client called it. Use /api/v2/notes.
```

A line counts only in the pull request that adds it, and one that matches no
change fails the check. The fingerprint names the route and the kind of change
and not every detail, so a later push can make the change worse under the same
line. Read the route again before you merge.

### What it does not see

- **The `x-` fields:** `x-permission`, `x-step-up`, `x-idempotent`,
  `x-rate-limit`. A route that starts to ask for step-up breaks its clients and
  passes. Say so in the pull request.
- **What a field means.** An amount that starts to include the fee has the same
  type as before.

It can also be wrong the other way: a changed schema inside a `oneOf` or `anyOf`
may be reported as removed. If the old request is still accepted, declare it
with that as the reason.

## Calling the API from the interface

```ts
import { $api, api } from '~lib/api/client'

// A read, as a query
const me = $api.useQuery('get', '/api/v1/me')

// A write, with the key its operation needs
await api.POST('/api/v1/notes', {
  params: { header: { 'Idempotency-Key': key } },
  body: { text: 'Hello' },
})
```

A failed response is thrown as an `ApiError` with `status`, `code` and
`fieldErrors`. Take the key from `createIdempotencyKeys` and send with
`sendWithIdempotencyKey`, or with `sendWrite` for a route behind step-up. Give a
mutation `writePolicy(operationId)`: it is never retried, and two of them cannot
be in flight at once.

## Routes for schedulers

Contracts of the routes under `/api/cron` say `auth: 'cron'`. The caller sends
`Authorization: Bearer <CRON_SECRET>`, checked in constant time. Without
`CRON_SECRET` in the environment the route answers 503 `CRON_NOT_CONFIGURED`, so
nothing is open by default.

There is no session, so no permission, no step-up and no idempotency key. The
rate limit is one count per operation for every caller. The handler gets the
connection pool as `db` and not a transaction, since background work commits its
own.

## Routes for other systems

The partner API under `/api/partner/v1` takes an API key and nothing else: a
session cookie opens nothing there, and a key opens nothing anywhere else.
`defineRoute` refuses a contract under that path that is not a `GET`, takes no
key or names no `keyScope`. [Integrations](integrations.md) has the routes, the
keys and the webhooks.

## Routes that are not built this way

`/api/auth/*`, which Better Auth serves, and `/api/csp-report`, which takes
violation reports from browsers.
