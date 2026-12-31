# 0005: Idempotency in four layers

Status: accepted

Date: 2026-11-29

## Context

The most expensive bug in a money product is doing something twice, and
nobody has to be careless for it to happen:

- A response is lost. The customer sees an error and presses the button again.
- A client library, a proxy or a mobile network retries on its own.
- A worker handles an event, crashes before it records that, and handles it
  again.
- An operator replays a webhook.

One guard does not cover these. A client key does nothing for a worker's
retry. A ledger constraint stops the second posting and still lets a second
transfer row exist.

## Decision

Four layers, from the browser to the ledger.

### 1. The client key

An open form keeps one key per request body (`src/lib/api/idempotency.ts`).
A resubmit after a lost response sends the same key, and so does the request
that goes out again after a step-up. An edited form gets a new one.

The key alone does not stop a double click: the first request can succeed and
release the key before the second leaves. `useSubmitGuard` lets one send of a
form run at a time.

### 2. The server record

`runIdempotent` claims the key, runs the work and stores the response in
**one transaction** (`idempotency_records`, unique on namespace, principal
and key). The stored response exists exactly when the writes do. Two requests
that arrive together resolve to one: the second waits on the unique index and
then replays.

| Situation                                                   | Answer                        |
| ----------------------------------------------------------- | ----------------------------- |
| Same key, same request, first one finished                  | The stored response           |
| Same key, different request                                 | `IDEMPOTENCY_CONFLICT`        |
| Same key after its record was purged (layer 3)              | `IDEMPOTENCY_CONFLICT`        |
| Same key, first one still running                           | `IDEMPOTENCY_IN_PROGRESS`     |
| Stored response for a resource that failed or was cancelled | `IDEMPOTENCY_RESOURCE_CLOSED` |
| The work threw                                              | Nothing stored: try again     |

`IDEMPOTENCY_RESOURCE_CLOSED` is there because a stored "201 created" goes
stale. If the transfer has failed since, replaying that success tells the
customer their money moved.

Records live for 24 hours.

### 3. A unique index on the resource

`transfers`, `orders` and `conversions` carry the key themselves, under a
partial unique index named `<table>_idempotency_key`. It outlives the 24
hours, and it catches a code path that skips layer 2. `defineRoute` answers a
violation with 409 `IDEMPOTENCY_CONFLICT`. As a 500, the client would retry
it under the same key for ever.

The record's id is made from the table, the customer and the key
(`src/server/db/record-id.ts`). A request that comes again is therefore about
the same record, and its journal has the same reference in layer 4. The id is
no secret: every read checks whose record it is.

### 4. The ledger hash

A journal is identified by its kind, the record it is about and its entries
(`uniq_hash`, and unique `(kind, reference)`). Posting it again returns the
first posting and moves nothing. This is what covers a worker's retry, a
replayed webhook and a backfill run twice: none of them has a client key, and
all of them end in `post`.

The reference has to be the same on every run. Most journals name a record
that was committed before them. A fill is written together with its journals,
so its id is made from the order and the broker's fill id. In TigerBeetle the
transfer ids are made from the same parts
([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).

### What each layer cannot do

| Layer          | Blind spot                                                   |
| -------------- | ------------------------------------------------------------ |
| Client key     | Clients that send no key, and anything that happens later    |
| Server record  | Work that runs outside a request. Records expire             |
| Resource index | Side effects that are not that row                           |
| Ledger hash    | A duplicate that never posts, such as a second pending order |

## Consequences

- The work does all its writes through the transaction it is given. Provider
  calls go through the outbox ([ADR 0006](0006-postgres-outbox.md)).
- With the ledger in TigerBeetle one write is outside that transaction: the
  lock of a request. If the commit after it is lost, the same key takes the
  lock over. If nobody sends the request again, background work gives the
  money back and the key is spent.
- A request that waits for a concurrent one holds a database connection while
  it waits.
- A thrown error is not stored, so a retry runs the work again. To have an
  error replayed, return it as a response.
- Whether a record is closed is asked per route. A route whose record can fail
  later names it with `resource` ([the API](../api.md#1-write-the-contract)).
  Without that it replays as stored.
- The replay comes before the step-up check, so a retry of a finished request
  gets its answer although its grant is spent
  ([ADR 0009](0009-step-up-grants-on-the-server.md)).
