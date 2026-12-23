# 0005: Idempotency in four layers

Status: accepted

## Context

The most expensive bug in a money product is doing something twice: two
withdrawals for one click, two orders for one tap. It happens without
anyone being careless:

- A request reaches the server and its response is lost. The person sees
  an error and presses the button again.
- A client library, a proxy or a mobile network retries on its own.
- Someone double clicks.
- A worker handles an event, crashes before it records that, and handles
  it again.
- An operator replays a webhook.

One guard does not cover all of these. A client key does nothing for a
worker retry. A ledger constraint stops the second posting but lets a
second transfer row exist. Each layer below catches what the one above
it can miss.

## Decision

Four layers, from the browser to the ledger.

### 1. The client key

`src/lib/api/idempotency.ts`. Each open form has a set of keys, one per
content: the same request body always gets the same key.

- A resubmit after a lost response sends the same key.
- A request that is answered with a step-up challenge and sent again
  after verification sends the same key.
- An edited form is a different request and gets a different key.
- The key is released once the request succeeds, or when the server
  says it is spent, so the next submit starts fresh.

Covers: retries by a well-behaved client, which is most duplicates.

It does not cover a double click on its own. The first request may
succeed and release the key before the second is sent, and the second
is then a new request. The form stops that one: `useSubmitGuard`
(`src/lib/api/submit-guard.ts`) lets one send of a form run at a time.
The withdrawal form has the same guard in `useStepUpForm`, and a second
stop, since each withdrawal uses up a fresh check.

### 2. The server record

`src/server/idempotency/store.ts`, table `idempotency_records`, unique
on `(namespace, principal_id, key)`.

`runIdempotent` claims the key, runs the work and stores the response in
**one transaction**. The response exists exactly when the work's writes
do. A second request with the same key and body gets the stored response
and the work does not run. Two that arrive together resolve to one
executor: the second waits on the unique index, then replays.

| Situation                                                   | Answer                        |
| ----------------------------------------------------------- | ----------------------------- |
| Same key, same request, first one finished                  | The stored response           |
| Same key, different request                                 | `IDEMPOTENCY_CONFLICT`        |
| Same key after its record was purged (layer 3 below)        | `IDEMPOTENCY_CONFLICT`        |
| Same key, first one still running                           | `IDEMPOTENCY_IN_PROGRESS`     |
| Stored response for a resource that failed or was cancelled | `IDEMPOTENCY_RESOURCE_CLOSED` |
| The work threw                                              | Nothing stored: try again     |

`IDEMPOTENCY_IN_PROGRESS` carries a retry-after hint, and the client
keeps its key. The other two codes mean the key is spent.

`IDEMPOTENCY_RESOURCE_CLOSED` exists because a stored "201 created" can
go stale. If the transfer it created has since failed, replaying that
success would tell the customer their money moved. The store asks each
resource type, through the `isResourceClosed` hook, whether the record
has ended badly, and refuses to replay a success for one that has.

Keys are version 4 or version 7 UUIDs. Complete records live for 24
hours and are then purged. The rules are pure functions in
`src/domain/idempotency`.

Covers: any client that sends a key, including ones that retry on their
own, and concurrent duplicates.

### 3. A unique index on the resource

The tables that hold money movements carry the key themselves, with a
partial unique index on `(account, idempotency_key)`. This arrives with
`transfers` and `orders`.

Covers: a bug or a bypass in layer 2. If the idempotency record is
purged early, written under the wrong namespace or skipped by a new code
path, the second insert still fails on the index. It also outlives the
24 hours of the record.

Such an index is named `<table>_idempotency_key`, as
`transfers_idempotency_key`. A test checks every unique index with an
`idempotency_key` column against that name. `defineRoute` reads a
unique violation of one of them in an idempotent route as the key being
spent: it answers 409 `IDEMPOTENCY_CONFLICT`, and the client drops the
key, instead of a 500 that it would retry with the same key for ever.

The id of a transfer, an order or a conversion is made from the same
columns: the table, the customer and the key (`requestRecordId` in
`src/server/db/record-id.ts`). So a request that comes again is about the
same record, and its lock has the same reference in layer 4. The same key
now meets the primary key before the index, and `defineRoute` reads that
violation the same way. The index stays, for records from before their
ids were made like this. A record made without a key, as a script makes
one, has a random id.

An id made from a key is not a secret, and nothing treats it as one:
every read of a record asks whose it is. Another customer who sends the
same key gets another id.

### 4. The ledger hash

`ledger_journals.uniq_hash` and the unique `(kind, reference)`. A
journal is identified by what it is: its kind, the business object and
its entries. Posting it again returns the first posting and moves no
balance.

Covers: everything after the request. A worker that retries, an outbox
event handled twice, a webhook replayed by an operator, a backfill
script run again. None of these has a client key, and all of them end in
`post`.

With the ledger in TigerBeetle the ids of its transfers are made from the
same parts, and hold there what the hash holds in Postgres
([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).

The business object has to have the same id each time. Most journals name
a record that was committed before them. A fill is written in the commit
of its own journals, so its id is made from the order and the broker's id
for the fill.

## What each layer cannot do

| Layer          | Blind spot                                                   |
| -------------- | ------------------------------------------------------------ |
| Client key     | Clients that send no key, and anything that happens later    |
| Server record  | Work that runs outside a request. Records expire             |
| Resource index | Side effects that are not that row                           |
| Ledger hash    | A duplicate that never posts, such as a second pending order |

No row of that table is empty, which is why there are four.

## Consequences

- The work inside `runIdempotent` must do all its writes through the
  transaction it is given. Calls to providers do not belong there: they
  go through the outbox (ADR 0006). With the ledger in TigerBeetle one
  write is outside, the lock of a request. It is the last write of the work,
  and a commit that is lost after it leaves the lock there. The same key
  takes it over. If nobody sends that again, background work gives the money
  back, and the key is spent: `IDEMPOTENCY_CONFLICT`.
- A request that waits for a concurrent one holds a database connection
  while it waits, for at most `waitMs`.
- Only responses the work returns are stored. A thrown error leaves no
  record, so a retry runs the work again. Work that wants an error to be
  replayed returns it as a response.
- The route builder, `defineRoute`, reads the `Idempotency-Key` header,
  hashes the request and maps each outcome to HTTP: the stored answer
  for a replay, and a 409 for a conflict or a request still in progress,
  with `Retry-After` where it applies. A route asks for it with
  `idempotent: true` in its contract ([docs/api.md](../api.md)).
- The closed-resource check is per route. A route whose record can fail
  later names it with `resource` in its contract, gives `defineRoute`
  the check and returns the record's id. Only such a route can answer
  409 for a closed resource, and only such a route lists it in the API
  reference. A route with `resource: null` replays as stored.
- The replay is answered before the step-up check. A retry of a request
  that already succeeded gets its stored answer even though the grant
  that let it through is gone (ADR 0009).
