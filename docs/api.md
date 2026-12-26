# The API

Every route under `src/app/api` is built from a **contract**. The
contract says what the route takes, what it answers and what it needs,
and one function, `defineRoute`, enforces it. The OpenAPI document and
the typed client are generated from the same contracts, and CI fails
when they fall behind. The reasons are in
[ADR 0010](adr/0010-openapi-from-zod-contracts.md).

- The document: [`openapi/openapi.json`](../openapi/openapi.json), also
  served at `/api/openapi.json`.
- The contracts: `src/server/http/contracts`.
- The client: `src/lib/api/client.ts`.

## What a request goes through

`defineRoute` runs the same steps for every route, in this order. A
request that fails a step is answered there and goes no further.

| Step           | What happens                                                              | Fails with              |
| -------------- | ------------------------------------------------------------------------- | ----------------------- |
| 1. Auth        | The session is read. The caller's roles must hold the route's permission  | 401, 403                |
| 2. Rate limit  | One request is counted for this caller and operation                      | 429 with `Retry-After`  |
| 3. The request | Path, query and body are checked against the contract                     | 400, 413, 415, 422      |
| 4. Replay      | A finished request with the same `Idempotency-Key` gets its stored answer | 409 on a conflict       |
| 5. Step-up     | A grant that covers the request must exist. A single-use one is spent     | 403 `STEP_UP_REQUIRED`  |
| 6. The handler | Runs. Its answer is checked against the contract too                      | What the handler throws |

A route of the ops console (under `/api/ops/`) also refuses, in step 1,
a credential that is not a person's session: 403
`OPS_SESSION_REQUIRED`, whatever its roles. And for a day it takes no
change from a person who got back into their own account, but a freeze: 403
`RECOVERY_HOLD` ([recovery](auth/recovery.md)).

A body can take minutes to come, and somebody can hold it back on purpose.
So once it is there the session is read again, and one that has ended
meanwhile is refused with 401. The permission and the hold of a recovery are
asked for again in the transaction.

A route of the partner API (under `/api/partner/`) reads an API key in
step 1 instead of a session, and nothing else. See
[Routes for other systems](#routes-for-other-systems).

A route for a scheduler has another first step. It reads no session and
checks the caller's bearer token against `CRON_SECRET`, in constant
time. A deployment without the secret answers 503 `CRON_NOT_CONFIGURED`
and runs nothing. See [Routes for schedulers](#routes-for-schedulers).

Steps 4 to 6 share one database transaction. The idempotency record,
the grant, the handler's writes and its audit rows commit together or
not at all.

Replay comes before step-up on purpose. A retry of a request that
already succeeded gets its stored answer, even though the grant that let
it through has been spent or has expired since.

## Errors

Errors are problem documents (RFC 9457), sent as
`application/problem+json`:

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

Branch on `code`. It is stable. `detail` is written for people and may
change. `requestId` is also the `x-request-id` response header and the
`request_id` of every audit row the request wrote. A validation error
carries `errors`, a list of `{ path, message }`. A payment there is no room
for carries `room`: how much may move now, and when more may
([what may leave](limits.md#when-there-is-no-room)).

The codes are listed in `src/lib/api/problem.ts`. The API reference
shows, per operation, which ones it can answer with.

After `STEP_UP_REQUIRED` ask for a verification with `verifyStepUp`, and
then send the same request again under the same key. The verification
carries the `scope` of the error, the proof and, for a scope whose code
covers one request, that request: `params` for what the path names, and
the `body` as it will be sent. A role change is such a request, and so is
every payment. The grant is good for that one and no other. The API
reference lists the scopes at `ApprovedRequest`, and
[step-up.md](step-up.md#what-a-code-for-one-request-covers) has an
example.

A handler answers with an error by throwing `ApiProblem`. Anything else
that is thrown becomes a 500 with no detail, and the detail goes to the
log with the request id.

## Adding a route

Say the route is `POST /api/v1/notes`, which stores a note.

### 1. Write the contract

`src/server/http/contracts/notes.ts`:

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

Every setting is written out, including the ones that are off. Decide
each one:

- `auth`: `session` unless anyone on the internet may call it, which is
  `public`. `cron` is for a route only a scheduler calls.
- `permission`: a permission from `src/domain/authz/permissions.ts`, or
  `null` when being signed in is enough.
- `stepUp`: a scope from `src/domain/step-up/policy.ts` for a sensitive
  write, or `null`. A scope whose code covers one request guards one
  route, and that route takes no query. A new route that moves money gets
  a scope of its own.
- `idempotent`: `true` for a write that must not happen twice. Then the
  route needs an `Idempotency-Key` header. A record the route creates
  keeps the key too, under a partial unique index named
  `<table>_idempotency_key`, such as `transfers_idempotency_key` on
  `(customer_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
  When the same key reaches that index after its idempotency record
  was purged, `defineRoute` answers 409 `IDEMPOTENCY_CONFLICT`, which
  tells the client the key is spent. Under another name it would be a 500. A test checks the names of every such index.
  A table in `REQUEST_TABLES` (`src/server/db/record-id.ts`) also makes
  its ids from the customer and the key, and its primary key is answered
  the same.
- `resource`: the kind of record the route creates, such as
  `'transfer'`, when that record can fail or be cancelled later.
  Otherwise `null`. A route that names one passes a check to
  `defineRoute(contract, { isResourceClosed })` and returns
  `resource: { type, id }` from its handler. A replay then answers 409
  `IDEMPOTENCY_RESOURCE_CLOSED` instead of an old success for a record
  that has since gone bad. TypeScript asks for both parts.
- `rateLimit`: a limit per caller, or `null`. Every route that needs a
  session has one.

One more is for the few writes that need it, and left out elsewhere:

- `transaction: 'own'`: the handler does its work on connections of its
  own, as anything that goes through Better Auth does. The route then holds
  no transaction, and `db` is the pool. With one, a request would hold a
  connection and wait for another, and five at once would stop the
  instance. Such a route takes no key and no step-up.

Add the contract to the list in `src/server/http/contracts/index.ts`.

### 2. Write the handler

`src/app/api/v1/notes/route.ts`. The folder is the path, and the export
is the method:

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

The handler gets the session, the caller's roles, and the path, query
and body already checked and typed. It holds no access logic.

- `db` is the route's transaction for a write. Do every write through
  it, and call `audit` for anything worth a trail. They commit together.
- Return one of the contract's responses. TypeScript refuses another
  status or a body of another shape.
- To refuse, throw an `ApiProblem` with a status and a code. In an
  idempotent route that stores nothing, so the client can fix the
  request and send it again with the same key.
- Do not call a provider from a handler. Append an outbox event, and
  let its handler make the call (ADR 0006).
- After appending an event, call `kickBackgroundWork()`. It runs a
  short drain once the response has been sent, so the customer does
  not wait for the next scheduled tick (ADR 0007).

### Routes for customers

A session says who is asking. It does not say they are a customer:
staff sign in too, and have no customer record. Two guards cover that,
both called first in the handler with the route's `db`:

```ts
// Reading something of the customer's own, such as balances
const customer = await requireCustomer(db, session)

// A write that moves money
const customer = await requireCapability(db, session, 'withdraw')
```

- Customer access needs both the customer record and the `customer`
  role. `requireCustomer`, `requireCapability` and `capabilitiesOf`
  answer 403 `CUSTOMER_REQUIRED` to a user without either, for reads
  and writes alike. Removing the role takes away the person's access
  to their account but not their money: the record, its ledger account
  and its balances stay, and access returns if the role is given back.
  A person moves their money out through the account closing that a
  later version brings.
- `requireCustomer` answers 403 `CUSTOMER_REQUIRED` to a user without
  a customer record. A closed or unverified customer passes: looking
  at their own balances and history stays open to them.
- `requireCapability` also asks the eligibility rules in
  `src/domain/eligibility` whether the action is open, and answers 403
  with the reason as the code, such as `IDENTITY_NOT_VERIFIED`, or `IDENTITY_DECLINED` for a customer whose application was declined for good. Inside
  a write it locks the customer row until the commit, so a restriction
  that lands at the same moment is either seen or comes after, and what one
  customer asks for goes one at a time
  ([the order of locks](ledger.md#the-order-of-locks)). Taking
  the `customer` role away (`setRoles`) locks the same row first, so it
  too waits for a write that already passed its check.
- List what the guard can answer in the contract's `problems`:
  `customerRequiredProblem` for the first, `...ineligibleProblems(action)`
  for the second. Both are in `contracts/shared.ts`.

The interface reads the same rules from `GET /api/v1/me/capabilities`,
through `useCapabilities()` and `ActionGate`, to show a disabled button
with its reason instead of a button that fails. The gate disables its
controls with a `<fieldset disabled>`, in the server's markup too, and
puts the reason in a note before them in the reading order, which is
also the fieldset's description, so a person on a screen reader hears
why the action is off.

### Rows that people act on

A member of staff opens a hold, reads it, and presses Release. In
between, a colleague may have decided it, or a background step may
have moved it on. A write that was decided on an old state must not
land on the new one.

So a row that people act on carries a version, and a write says which
version it was decided on:

- **The column.** `version: rowVersion()` in the schema, from
  `src/server/db/schema/columns.ts`: `integer not null default 1`. It
  starts at 1, and the database adds one on every update of the row.
  The table's custom migration attaches the trigger that does it, after
  the table is made:

  ```sql
  SELECT attach_row_version('holds');
  ```

  That creates `holds_row_version`, a `BEFORE UPDATE ... FOR EACH ROW`
  trigger that runs `bump_row_version()` (migration `0018_row_version`).
  Every update then adds exactly one, however it is written: through
  the query builder or by hand, with the version in its `set` or a
  spread of the row, as an upsert or as an `UPDATE ... FROM`. A value
  an update gives the column is ignored, so never set it. The column
  is always called `version`, and the name is kept for this: a test
  fails for any table with a `version` column and no trigger.

- **The response.** The record is sent with its `version`
  (`versionSchema` in `contracts/shared.ts`).
- **The request.** The write carries `expectedVersion`, the version the
  person was looking at (`expectedVersionSchema`).
- **The check.** The handler locks the row, then compares:

  ```ts
  const [hold] = await tx
    .select()
    .from(holds)
    .where(eq(holds.id, params.holdId))
    .for('update')
  assertFresh(hold.version, body.expectedVersion)
  ```

  `assertFresh` is in `src/server/http/fresh.ts`. When the versions
  differ it answers 409 with the code `STALE_RECORD` and the detail
  "This changed since you loaded it. Reload and try again." Nothing is
  changed. Lock first, or two requests with the same version could both
  pass.

- **The contract.** List `staleRecordProblem` among its `problems`.
- **The interface.** On `isStaleRecord(error)` it loads the record again
  and lets the person look before they act. It never sends the same
  request again by itself.

#### A stale row is not a business refusal

Both are a 409, and they mean different things:

|              | Stale row                              | Business refusal                            |
| ------------ | -------------------------------------- | ------------------------------------------- |
| Code         | `STALE_RECORD`, the same everywhere    | A code of its own, such as `HOLD_DECIDED`   |
| It says      | "You were looking at an old copy"      | "The record does not allow this"            |
| Reloading    | Helps: the person sees what changed    | Does not help: the answer stays the same    |
| What to show | The fresh record, and the choice again | The reason, and no way to repeat the action |

One refusal is an exception, and only with the ledger in TigerBeetle:
`LEDGER_AHEAD`. An earlier decision about the record moved its money and was
lost before it was saved. Loading the record again after a minute can show
it. If it does not, making that earlier decision again helps, and the
message says which one it was.

Check for a stale row first, then for what the record allows. A person
whose copy is old should be told to reload, not be given a refusal
about a state they have not seen.

The 409s of an idempotency key are a third kind. They are about the
key and the request, not about the record
([ADR 0005](adr/0005-four-layer-idempotency.md)).

### A timeline for the customer

A record that moves through states has its moves in the transitions
log (`src/server/transitions`). A route that shows them to the customer
turns them into a timeline:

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

- The log is written for the product and its staff. A row holds a
  reason code, the detail of the move and who made it, and some of that
  is not for the customer: the name of a screening rule, the member of
  staff who released a hold, what a provider answered.
- So nothing of a row reaches the timeline by itself. `describe` says
  what to show for each move, in the flow's own words, and returns
  `null` for a move the customer should not see. An entry carries the
  id, the time, and what `describe` returned.
- That includes the state. `describe` returns the public state of the
  step, from the same short list as the record's own public state
  (`in_review`, `failed`), never the row's `toState`. A product keeps
  states such as `held`, `parked` or `rejected` that tell a customer
  more than the copy rules allow. Each flow has a test that no such
  state reaches the customer's timeline.
- A state `describe` does not know should come back `null`. An entry
  that is missing is better than one that leaks.
- In the contract the list is `z.array(timelineEntrySchema)`, from
  `contracts/shared.ts`. In the interface, `Timeline` from the UI kit
  takes the entries as its `steps`.
- Steps that have not happened are not in the log. A flow that shows
  them adds them after the others, with the tone `upcoming`, as
  `transferSteps` and `orderSteps` do in the interface. It adds one only
  while it is sure to come. A record in review has none: its next step
  is not decided yet, and a promise would tell the customer something
  that nobody knows.

### A line over time

Two routes give the points of a chart: what a share cost
(`GET /api/v1/instruments/{symbol}/history`) and what a customer had in all
(`GET /api/v1/portfolio/history`). A third should keep the same rules:

- It takes a `range` from the short list in `src/domain/market/history.ts`,
  and no dates. The points stand on whole steps of the clock, 180 steps at
  most, so the past looks the same each time it is asked for.
- The last point is now, and has the value that another route says beside the
  chart. An amount that stands on the screen twice is one amount.
- Oldest first, times in UTC, amounts as decimal strings. The browser writes
  the times for the zone of the person who reads.
- When a part of it cannot be worked out, it answers with a problem and not
  with a shorter line.

[What a chart is read from](ledger.md#what-a-chart-is-read-from) says how the
totals of the past are worked out.

### 3. Generate

```bash
pnpm api:generate
```

This updates `openapi/openapi.json` and the three files in
`src/lib/api`. Commit them with the route. `pnpm api:check` is what CI
runs, and it fails when they are out of date.

### 4. Test

Two tests fail until the route is complete, without a change to them:

- `src/app/api/routes.test.ts` checks that the handler is built by
  `defineRoute`, for the method it is exported as and the path it sits
  at, and that every contract has a route.
- `src/app/api/api.integration.test.ts` calls every route as every
  role. It needs a sample request for the new operation, in its
  `samples` table.

Then add tests for what the route does, next to those.

## Changing a route

A client that was built against the old document has to keep working.
On each pull request CI compares `openapi/openapi.json` with the one on
the base branch, using [oasdiff](https://github.com/oasdiff/oasdiff),
and fails on a change that breaks a client. To run it here, with Docker
running:

```bash
git fetch origin
pnpm api:breaking                        # against origin/main
pnpm api:breaking --base upstream/main   # against another ref, in a fork
```

It compares with the commit where the branch left the base, and reads
the document in the working tree, so run `pnpm api:generate` first.

| Change                                                         | The check              |
| -------------------------------------------------------------- | ---------------------- |
| A route, an optional parameter or a response property is added | Passes                 |
| A value is added to an enum in a response, such as a new code  | Passes, with a warning |
| A route or a response property is removed, or a type changes   | Fails                  |
| A parameter or a request property is removed                   | Fails                  |
| A parameter or a request property is added, and it is required | Fails                  |

The first two rows ask something of a client: ignore a property you do
not know, and have a default for a value you do not know. oasdiff
draws some of these lines elsewhere, and
[`breaking.mjs`](../scripts/api/breaking.mjs) lists where this repo
differs.

### Breaking a client on purpose

Declare it. The check prints a line for each breaking change. Add the
line to
[`openapi/breaking-changes.txt`](../openapi/breaking-changes.txt) with
your reason after the colon:

```text
80b38ec23ba5 GET /api/v1/notes api-path-removed-without-deprecation: No client called it. Use /api/v2/notes.
```

- The reviewer sees the line and the reason next to the change.
- A line counts only in the pull request that adds it. Once merged it is
  a record. The same change made again later needs a new line with a
  reason of its own.
- The fingerprint names the route and the kind of change, not every
  detail of it. A later push to the same pull request can make the change
  worse under the same line, so read the route again before you merge.
- A new line that matches no change fails the check too, so the file
  does not say something that never happened.

### What it does not see

- **The `x-` fields.** oasdiff reads past `x-permission`, `x-step-up`,
  `x-idempotent` and `x-rate-limit`. A route that starts to ask for
  step-up or for another permission breaks its clients and passes. Say
  so in the pull request. A route that becomes idempotent is seen,
  because its `Idempotency-Key` header becomes required.
- **What a field means.** An amount that starts to include the fee has
  the same type as before.

It can also be wrong the other way. When a schema that is used inside a
`oneOf` or `anyOf` of a request changes, oasdiff may say the variants were removed.
If the old request is still accepted, declare it with that as the
reason.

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

- A failed response is thrown as an `ApiError` with `status`, `code`
  and `fieldErrors`, a map from field path to message.
- Take the key from `createIdempotencyKeys` and send with
  `sendWithIdempotencyKey`, so a resubmit of the same content is the
  same request to the server.
- For a route behind step-up use `sendWrite`, which also handles the
  challenge, and asks for the code for exactly what it sent. See
  [step-up.md](step-up.md).
- Give a mutation `writePolicy(operationId)`. It is never retried, and
  two of them cannot be in flight at once.

## Routes for schedulers

The routes under `/api/cron` are called by a scheduler: the platform's
cron, a workflow, or `curl` in a runbook. Their contracts say
`auth: 'cron'`.

- The caller sends `Authorization: Bearer <CRON_SECRET>`. Anything else
  is a 401. There is no session and no user, so such a route cannot ask
  for a permission, step-up or an idempotency key.
- Without `CRON_SECRET` in the environment the route answers 503
  `CRON_NOT_CONFIGURED`. Nothing is open by default.
- There is no same-site check. That check protects a cookie the browser
  attaches by itself, and a bearer token is never attached by itself.
- The rate limit is one count per operation, shared by every caller,
  and it is counted after the secret was checked.
- The handler gets the connection pool as `db`, not a transaction.
  Background work opens and commits its own transactions.
- Audit rows written through `audit` carry the actor `system` and the
  trigger `schedule`.
- In the API reference these operations show bearer auth.

## Routes for other systems

The partner API, under `/api/partner/v1`, is what another system of the
business reads with an API key: an accounting system, a data pipeline.
What it answers, the keys and the webhooks that go with it are in
[integrations.md](integrations.md), and the reasons in
[ADR 0014](adr/0014-api-keys.md). Its contracts say
`auth: 'api_key'` and name a `keyScope`.

- The caller sends `Authorization: Bearer <key>`. Nothing else is read:
  a session cookie sent along opens nothing, and so does a key in the
  query string. A key that is missing, unknown, wrong, revoked or
  expired is a 401 `UNAUTHENTICATED`, in the same words each time. A
  key without the route's scope is a 403 `FORBIDDEN`.
- `defineRoute` checks the contract when it is defined: a route under
  `/api/partner/` must take a key and name its scope, no other route
  may take one, and such a route must be a `GET`. A contract that
  breaks one of these fails at once, in every test that loads it.
- The rate limit is counted for each key and route, 120 a minute.
- There is no permission, no step-up and no idempotency key. The routes
  only read, and they write nothing but the time a key was last used,
  at most once a minute.
- A transfer is answered as its customer sees it, through the same
  view as the customer's own routes, so a compliance fact cannot leak
  through a key.
- In the API reference these operations are under the tag Partner, and
  show bearer auth.

| Route                                        | Operation              | Scope            |
| -------------------------------------------- | ---------------------- | ---------------- |
| `GET /api/partner/v1/transfers`              | `listPartnerTransfers` | `transfers:read` |
| `GET /api/partner/v1/transfers/{transferId}` | `getPartnerTransfer`   | `transfers:read` |
| `GET /api/partner/v1/events`                 | `listPartnerEvents`    | `events:read`    |

The keys themselves are made, rotated and revoked through the ops
routes under `/api/ops/v1/api-keys`, by an admin
([the ops console](ops.md#integrations)).

## Routes that are not built this way

Two, each for a reason, and listed by name in `routes.test.ts`:

- `/api/auth/*` is served by Better Auth, which owns its contract.
- `/api/csp-report` takes violation reports from browsers.
