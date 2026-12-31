# 0015: Outbound webhooks from the outbox

Status: accepted

Date: 2026-12-19

## Context

The business's other systems want to know when a transfer ends without
polling. That is easy to get wrong where it matters:

- A webhook sent for a move that rolled back reports money that never moved.
  One lost in a crash reports nothing.
- An endpoint that is slow or down must not hold up a payout.
- The URL is typed by a person, and the app calls it from inside its own
  network, next to the database and the platform's metadata service.
- A receiver has to tell a genuine webhook from a forged or replayed one.

## Decision

- **Told in the transaction of the move.** `moveTransfer` appends an outbox
  event when a transfer reaches a state its customer sees as an end:
  completed, failed or returned. A hold or a parked transfer makes no event.
  Each transfer makes each type once.
- **Events are numbered under a lock,** so the order of the numbers is the
  order of the commits. The partner API's events list can then be paged with a
  cursor and never skips an event that committed late.
- **Each try is an outbox event in a lane of its own,** drained after the
  money's work with what is left of the run.
- **Eight tries over about a day and a third,** then `failed` until someone
  presses Send again. A try records the status code, the time and a short
  reason, and never the answer's body: the URL could lead to a page nobody
  should read through the console.
- **Signed by the Standard Webhooks spec,** HMAC-SHA256 over the id, the
  timestamp and the body. During a rotation a webhook carries a signature for
  each secret.
- **The signing secret is encrypted, not hashed,** since signing needs it whole:
  AES-256-GCM with a key derived from `AUTH_SECRET`, bound to the endpoint's
  id.
- **One function makes the call, and it refuses the inside of the network.**
  https only, the name resolved once, every address checked to be public, the
  connection made to the checked address, no redirects, five seconds. It checks
  on every try ([the limits of it](../integrations.md#where-a-webhook-may-go)).
- **A thin body.** Ids, the type, the state, the amount and the time. The rest
  is read from the partner API with a key ([ADR 0014](0014-api-keys.md)).
- **At most ten active endpoints,** which bounds what one event sets off.
- **In demo mode no webhook leaves the app.** A sink inside it checks the
  signature.

## Alternatives

- **A broker or a hosted webhook service.** One more system to run, pay for and
  secure. The outbox already gives the transaction, the retries and a console
  for what is stuck.
- **Sending from the request that moved the money.** A slow endpoint holds the
  request up, and a call that went out before a rollback cannot be taken back.
- **A signing scheme of our own.** Every receiver would write its own check.
  With the spec, many have a library already.
- **A full record in the body.** A webhook sent to the wrong place, or logged by
  a proxy, would carry more. The partner API keeps the record behind a key you
  can revoke.
- **Delivery in order for each endpoint.** One event that fails would hold back
  every later one for up to a day. Receivers get the timestamp and the ordered
  events list.
- **Checking the URL only when it is saved.** The name can point somewhere else
  tomorrow.

## Consequences

- **At least once, in no order.** The call happens before the try commits, so a
  worker that stops in between sends the webhook again. A receiver must skip a
  `webhook-id` it has seen, or it may book a transfer twice.
- **A slow endpoint can delay the money's work, by up to five seconds.** The
  call is made inside the transaction of its event, and one kick runs at a time
  in a process. The lane is first in, first out, so an endpoint that hangs also
  holds up the others. Pause it early
  ([the runbook](../runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)):
  the app does not pause one by itself.
- **A paused endpoint misses events** and catches up from the events list.
- **A new `AUTH_SECRET` makes the signing secrets unreadable.** Tries fail
  without sending until each endpoint has a new one
  ([rotating a secret](../runbooks/secret-rotation.md#auth_secret)).
- **Admins alone see the whole URL,** since a path or a query can hold a token.
  The audit log keeps the host.
- **A try waits for a run of background work.** On a quiet deployment that is
  the scheduled tick.
