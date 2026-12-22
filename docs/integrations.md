# Integrations

How another system of the same business, such as an accounting system,
a data pipeline or a support tool, learns what happened to the money:
webhooks tell it when a transfer ends, and a read-only partner API lets
it read transfers and catch up on what it missed.

It is for the business's own systems. Customers do not get keys, and
there are no tenants: a key reads every customer's transfers, and an
endpoint hears about all of them. Staff with the admin role manage both
in the ops console, at `/ops/integrations`
([the ops console](ops.md#integrations)). The decisions are in
[ADR 0014](adr/0014-api-keys.md) and
[ADR 0015](adr/0015-outbound-webhooks.md).

## API keys

A key looks like `ak_` and twelve letters and digits, then `_` and 43
characters of secret. Everything up to the second `_` is its prefix:
the console shows it, and it opens nothing. The secret is shown once,
when the key is made or rotated. The app keeps a SHA-256 hash of it and
nothing it could show again.

Send it as a bearer token:

```bash
curl -H "Authorization: Bearer ak_..." https://app.example.org/api/partner/v1/transfers
```

| What            | How it works                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| Scopes          | `transfers:read` and `events:read`. Each route names the one it needs, and a key without it gets 403 `FORBIDDEN`      |
| Expiry          | 30, 90 or 365 days, or never, chosen when it is made                                                                  |
| A refusal       | 401 `UNAUTHENTICATED` with the same words for a missing, unknown, wrong, revoked or expired key                       |
| Rate limit      | 120 requests a minute for each key and route. Past it, 429 with `Retry-After`                                         |
| Last used       | Written at most once a minute for each key, and shown in the console                                                  |
| Where it counts | Under `/api/partner` only. A key opens no other route, and a session cookie opens no partner route                    |
| Audit           | Making, rotating and revoking a key are audited, with the prefix and never the secret. A read by a key is not audited |

Making a key and rotating one ask the admin for a fresh code
([step-up](step-up.md)). Revoking needs none, and works at once.

## The partner API

Three routes, all `GET`, all in the [OpenAPI document](../openapi/openapi.json)
under the tag Partner.

| Route                                        | Scope            | What it answers                                     |
| -------------------------------------------- | ---------------- | --------------------------------------------------- |
| `GET /api/partner/v1/transfers`              | `transfers:read` | Deposits and withdrawals, newest first, by `cursor` |
| `GET /api/partner/v1/transfers/{transferId}` | `transfers:read` | One transfer                                        |
| `GET /api/partner/v1/events`                 | `events:read`    | Every event, oldest first, after the cursor `after` |

A transfer is shown as its customer sees it: the kind, the rail, the
asset, the amount as a decimal string, the state the customer is shown,
whether that state can still change, the failure code the customer is
shown, and two times. It has no names, no bank details, no addresses
and nothing about screening: a withdrawal that screening holds is
`in_review`, and nothing says why. So is a deposit the bank took back
after the customer spent it. Other transfers that wait for a person, a
parked one or a send in a Travel Rule review, are `processing`. A test
holds a held transfer to exactly that (`src/app/api/partner/partner.integration.test.ts`).

## Webhooks

An endpoint is a URL, the event types it wants, and a signing secret.
The app tells it when a transfer ends, in the state its customer sees:

| Event               | When                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `transfer.settled`  | A deposit or a withdrawal completed                               |
| `transfer.failed`   | It failed, a withdrawal a person rejected after a hold among them |
| `transfer.returned` | The bank sent a deposit or a withdrawal back                      |

A hold, a parked transfer and the steps on the way make no event. Each
transfer makes each type at most once, so a deposit that settles and is
later returned makes two events, and a second move to the same end
makes none.

The body is thin on purpose. Anything more is read from the partner API
with a key, so a body that ends up in the wrong place says little:

```json
{
  "id": "6c1f0d4e-5a8b-5c3e-9f21-7d0b2e4a9c18",
  "type": "transfer.settled",
  "timestamp": "2026-12-19T10:00:00.000Z",
  "data": {
    "transferId": "0b9e2f6a-3c41-4d8e-a6f2-51c7e9d03b74",
    "customerId": "a3d5c8e1-7f20-4b96-8e3a-2c4f6b1d9e05",
    "state": "completed",
    "amount": "25.000000",
    "currency": "ACUSD"
  }
}
```

The same event, with the same `id`, is what the partner API's events
list shows. Its `timestamp` is when the transfer reached the state,
taken from the app's clock in the transaction of the move. It is not
when the event was published or sent, so it is the same on every try
and on Send again, and never later than the first try. The
`webhook-timestamp` header is the time of the try.

### Headers and the signature

Webhooks are signed by the [Standard Webhooks](https://www.standardwebhooks.com)
spec, and the signer is tested against the vector the spec's own
libraries use (`src/server/integrations/signature.test.ts`).

| Header              | Holds                                                                                |
| ------------------- | ------------------------------------------------------------------------------------ |
| `webhook-id`        | The event's id. The same on every try and on Send again: tell a repeat by it         |
| `webhook-timestamp` | When this try was signed, in seconds since 1970                                      |
| `webhook-signature` | `v1,` and a base64 HMAC-SHA256. Two of them, with a space between, during a rotation |
| `content-type`      | `application/json`                                                                   |

The secret is `whsec_` and 32 random bytes in base64. The signature is
the HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`, keyed with
the bytes after `whsec_`.

### Checking a signature in Node

Check it against the body exactly as it arrived, before any JSON
parser touches it, and refuse a timestamp more than five minutes away,
so a webhook that was caught on the way cannot be sent again later.
`src/server/integrations/signature.test.ts` runs this very block
against the app's own signer.

<!-- verify-webhook -->

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyWebhook(secret, headers, rawBody, now = Date.now()) {
  const id = headers['webhook-id']
  const timestamp = headers['webhook-timestamp'] ?? ''
  const signatures = headers['webhook-signature'] ?? ''
  if (!id || !/^\d+$/.test(timestamp)) return false
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest()
  return signatures.split(' ').some((entry) => {
    const [version, value = ''] = entry.split(',')
    const given = Buffer.from(value, 'base64')
    return (
      version === 'v1' &&
      given.length === expected.length &&
      timingSafeEqual(given, expected)
    )
  })
}
```

Then answer with a 2xx as soon as the webhook is stored, and do the
work after. Keep the `webhook-id` of what you processed and skip one you
have seen: the same webhook can arrive twice.

### Retries

A try that does not get a 2xx within five seconds failed. A redirect is
a failure too, and is not followed. Each failed try waits longer than
the one before:

| Try | Waits after the one before |
| --- | -------------------------- |
| 1   | None                       |
| 2   | 1 minute                   |
| 3   | 5 minutes                  |
| 4   | 30 minutes                 |
| 5   | 2 hours                    |
| 6   | 5 hours                    |
| 7   | 10 hours                   |
| 8   | 14 hours                   |

Eight tries over about a day and a third (`WEBHOOK_RETRY_WAITS_MS` in
`src/domain/integrations/webhooks.ts`). Up to a tenth is added to each
wait at random, so endpoints that failed together are not all tried
again at once. A try runs on the first run of background work after it
is due: after a request, or from the scheduled tick every 15 minutes
([ADR 0007](adr/0007-background-work-on-serverless.md)), so on a quiet
deployment a short wait can last until the next tick.

A try makes its call inside the transaction of its outbox event, and
keeps that event and the delivery locked until the call ends: five
seconds at most. One run of background work goes at a time in a
process, and the tries are taken oldest first. So a call can delay the
next run, the money's work with it, by up to its five seconds, and an
endpoint that hangs slows the webhooks of every other endpoint behind
it. No transfer waits for a webhook to commit. Pause an endpoint that
hangs early ([the runbook](runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)).

After the eighth failure the delivery is `failed`, and waits for a
person. **Send again** in the console starts a new round of eight with
the same `webhook-id` and the same body. It asks for no fresh code,
works on a delivery that was delivered too, and can be pressed again
each time a round has ended. So a receiver must skip a `webhook-id` it
has seen, or it may book the same transfer twice. Each try that ends
is recorded with its time, how long it took, the status code and a
short reason, never what the endpoint answered. Two kinds of try leave
no record, and are made again: one whose worker stops in the middle,
and one that fails inside the app itself, such as on a database error.
If the last attempt fails that way, it is recorded as `app_error`.

Some things a receiver should not count on:

- **Order.** Deliveries are tried one by one and retried apart, so a
  `transfer.returned` can arrive before the `transfer.settled` of the
  same transfer. Read the `timestamp`, or the events list, which is in
  order.
- **Exactly once.** A worker that stops after the call and before it
  records the try sends the same webhook again
  ([ADR 0015](adr/0015-outbound-webhooks.md)).
- **A paused endpoint catching up.** While an endpoint is paused, no
  delivery is made for it. The deliveries already waiting go out once
  it is resumed. Events in between are in the events list only.

### Catching up by the events list

A system that was down, or paused, or wants to be sure it missed
nothing, reads `GET /api/partner/v1/events` with a key that holds
`events:read`:

1. The first time, leave `after` out. The list starts at the first
   event.
2. Process the page, then store its `nextCursor`, and ask again with
   `after=<nextCursor>` while `hasMore` is true.
3. Later, ask again with the last cursor you stored. `nextCursor` is
   never null once there is an event: on a page with nothing new it is
   the cursor you sent.

The list is in the order the events were published, and an event that
commits late is never skipped: events are numbered under one lock, in
the transaction that writes them. An event's `id` is the `webhook-id`
of its webhooks, so a system that takes both keeps one set of ids
seen.

### Where a webhook may go

An admin types the URL, and the app makes the call from inside its own
network. So the one function that makes the call
(`src/server/integrations/send.ts`) refuses to be pointed at that
network:

- https only, with no user name, password or `#` part in the URL;
- the name is resolved once, and every address it has must be public:
  no private, loopback, link-local, metadata, shared, multicast or
  reserved range, and no IPv4 address written as IPv6
  (`src/server/integrations/addresses.ts`);
- the connection goes to the address that was checked, and nothing
  looks the name up again, so a name that answers differently the
  second time gets nowhere;
- no redirect is followed, one deadline of five seconds covers it all,
  and at most 16 KB of the answer is read and then thrown away.

The address is checked at every try, not when the endpoint is saved: a
name can lead somewhere else tomorrow. A refused try records "The URL
leads to an address that is not public. Nothing was sent".

The guard has limits. Any port is allowed. Every IPv6 global unicast
address passes, so in a deployment whose own network uses such
addresses, the hosts beside the app can be reached. A public address
that forwards to a private one cannot be told apart. And the outcome of
a try says whether a name resolves from where the app runs ("did not
resolve" against "not public"), though nothing is sent to it, so staff
who read the area can learn which inside names exist. A deployment that
needs more sends webhooks through an egress proxy with an allow list of
its own ([threat model](security.md#known-gaps)). In demo mode
no webhook leaves the app at all ([demo mode](demo.md#webhooks-go-to-a-sink-inside-the-app)).

## Rotation

**A key.** Rotate it in the console and choose how long the old secret
goes on working: not at all, one hour or 24 hours. The new secret is
shown once. Put it in the other system, then let the overlap run out.
For a secret that leaked, choose no overlap, or revoke the key, which
stops it at once. A second rotation during an overlap ends that
overlap: a key has two secrets at most.

**An endpoint's signing secret.** The same choices. During the overlap
every webhook carries two signatures, one for each secret, so a
receiver that holds either one accepts it. Give the receiver the new
secret, then let the overlap run out. The signing secrets are kept
encrypted with a key derived from `AUTH_SECRET`
(`src/server/integrations/secret-box.ts`), because signing needs the
secret itself. Replacing `AUTH_SECRET` leaves them unreadable: each try
then fails with "The signing secret could not be read" and sends
nothing, until the endpoint's secret is rotated
([rotating a secret](runbooks/secret-rotation.md#auth_secret)). That
rotation keeps no overlap, whichever was chosen: the old secret no
longer opens, so it cannot sign, and each webhook carries the new
secret's signature only.

## When an endpoint fails

The runbook has the steps: [an endpoint that keeps failing](runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing).

## What it leaves out

- **Writes.** The partner API only reads. A route that writes would
  need idempotency keys for keys, a scope per action, and audit rows
  for a key as an actor.
- **Other events.** Only the three ends of a transfer. Orders,
  conversions and identity reviews make no event.
- **Tenants.** One business, one set of keys and endpoints, each seeing
  every customer. Keys for customers, or for partners who should see
  some customers only, need an owner on every record a key reads.
- **Keys tied to an address.** A key works from anywhere. An allow list
  of addresses, or mutual TLS, is not built.
- **Per-endpoint rate limits.** The app sends as fast as background
  work runs. At most ten endpoints are active at once
  (`MAX_ACTIVE_WEBHOOK_ENDPOINTS`), which bounds what one event sets
  off.
- **Pausing by itself.** An endpoint that fails every time is not
  paused by the app. Each of its deliveries is tried eight times and
  then waits for a person.
- **Inbound webhooks.** Providers are still polled for status, not
  called back ([providers](providers/README.md)).
