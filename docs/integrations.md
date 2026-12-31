# Integrations

Another system of the same business, such as an accounting system or a data
pipeline, learns what happened to the money in two ways. Webhooks tell it when a
transfer ends. A read-only partner API lets it read transfers and catch up on
what it missed.

There are no tenants. A key reads every customer's transfers, and an endpoint
hears about all of them. Admins manage both at `/ops/integrations`. The
decisions are in [ADR 0014](adr/0014-api-keys.md) and
[ADR 0015](adr/0015-outbound-webhooks.md).

## API keys

```bash
curl -H "Authorization: Bearer ak_..." https://app.example.org/api/partner/v1/transfers
```

A key is `ak_`, twelve characters that name it, `_`, and 43 characters of
secret. The secret is shown once, when the key is made or rotated, and the app
keeps only its SHA-256 hash. A key has scopes (`transfers:read`, `events:read`)
and an expiry of 30, 90 or 365 days, or none. It may make 120 requests a minute
on each route. A missing, unknown, wrong, revoked or expired key gets the same
401 `UNAUTHENTICATED`, and one without the scope 403 `FORBIDDEN`.

Making and rotating a key take a step-up code. Revoking takes none and works at
once. All three are audited, with the prefix and never the secret. A read by a
key is not audited.

## The partner API

| Route                                        | Scope            | What it answers                                     |
| -------------------------------------------- | ---------------- | --------------------------------------------------- |
| `GET /api/partner/v1/transfers`              | `transfers:read` | Deposits and withdrawals, newest first, by `cursor` |
| `GET /api/partner/v1/transfers/{transferId}` | `transfers:read` | One transfer                                        |
| `GET /api/partner/v1/events`                 | `events:read`    | Every event, oldest first, after the cursor `after` |

A transfer is shown as its customer sees it, with no names, no bank details, no
addresses and nothing about screening. A held withdrawal is `in_review`, and
nothing says why.

## Webhooks

| Event               | When                                              |
| ------------------- | ------------------------------------------------- |
| `transfer.settled`  | A deposit or a withdrawal completed               |
| `transfer.failed`   | It failed, or a reviewer rejected it after a hold |
| `transfer.returned` | The bank sent it back                             |

A hold and a parked transfer make no event. Each transfer makes each type at
most once, so a deposit that settles and is later returned makes two.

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

`timestamp` is when the transfer reached the state. It is the same on every try,
and the `webhook-timestamp` header is the time of the try.

Webhooks are signed by the [Standard Webhooks](https://www.standardwebhooks.com)
spec, so a library for it will do. The signature is the HMAC-SHA256 of
`<webhook-id>.<webhook-timestamp>.<body>`, keyed with the bytes after `whsec_`.
During a rotation `webhook-signature` holds two, with a space between.

### Checking a signature in Node

Check the body exactly as it arrived, before any JSON parser touches it, and
refuse a timestamp more than five minutes away. A test runs this very block
against the app's signer.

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

Answer with a 2xx as soon as the webhook is stored, and do the work after.

**What a receiver must not count on:**

- **Exactly once.** The same webhook can arrive twice. Keep the `webhook-id` of
  what you processed and skip one you have seen, or you may book a transfer
  twice.
- **Order.** A `transfer.returned` can arrive before the `transfer.settled` of
  the same transfer.
- **A paused endpoint catching up.** Nothing is queued for it while it is
  paused. What it missed is in the events list.

### Retries

A try that gets no 2xx within five seconds failed, and so did a redirect. The
waits after a failure are 1, 5 and 30 minutes, then 2, 5, 10 and 14 hours: eight
tries in about a day and a third (`WEBHOOK_RETRY_WAITS_MS`), with up to a tenth
added at random. A try runs with background work, so on a quiet deployment a
short wait lasts until the next tick.

Each try that ends is recorded with its time, status code and a short reason,
and never the answer. A try whose worker stopped, or that failed inside the app,
is made again and leaves no record.

After the eighth the delivery is `failed`. **Send again** in the console starts
a new round with the same `webhook-id` and body, and works on a delivered
webhook too. The app does not pause an endpoint that keeps failing. One that
hangs delays every endpoint behind it, and the money's work by up to five
seconds, so pause it early
([the runbook](runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)).

### Catching up by the events list

1. Call `GET /api/partner/v1/events` without `after` the first time.
2. Process the page, store its `nextCursor`, and ask again with
   `after=<nextCursor>` while `hasMore` is true.
3. Later, start from the last cursor you stored. A page with nothing new returns
   the cursor you sent.

The list is in the order the events were committed and never skips a late one.
An event's `id` is the `webhook-id` of its webhooks.

### Where a webhook may go

An admin types the URL, and the app calls it from inside its own network. So
`src/server/integrations/send.ts` takes https only, resolves the name once,
requires every address to be public, connects to the address it checked, and
follows no redirect. It checks at every try, since a name can point somewhere
else tomorrow.

It has limits:

- Any port is allowed.
- Every IPv6 global unicast address passes. If your own network uses such
  addresses, the hosts beside the app can be reached.
- A public address that forwards to a private one cannot be told apart.
- The outcome of a try tells staff whether an inside name exists.

If you need more, send webhooks through an egress proxy with an allow list.

## Rotation

**A key.** Choose how long the old secret goes on working: not at all, one hour
or 24 hours. For a leaked one choose no overlap, or revoke it. A second rotation
during an overlap ends it.

**An endpoint's signing secret** has the same choices, and during the overlap
each webhook carries both signatures. The secrets are encrypted with a key
derived from `AUTH_SECRET`. Replacing `AUTH_SECRET` makes them unreadable: tries
fail without sending until each endpoint's secret is rotated, and that rotation
has no overlap ([rotating a secret](runbooks/secret-rotation.md#auth_secret)).

## What it leaves out

- **Writes.** The partner API only reads.
- **Other events.** Orders, conversions and identity reviews make none.
- **Keys for customers or partners** who should see only some customers. That
  needs an owner on every record a key reads.
- **Keys tied to an address,** and mutual TLS. A key works from anywhere.
- **Per-endpoint rate limits.** At most ten endpoints are active at once
  (`MAX_ACTIVE_WEBHOOK_ENDPOINTS`).
- **Inbound webhooks.** Providers are polled ([providers](providers/README.md)).
