# Step-up

Some actions ask for a fresh second factor, even from someone who is signed in.
Passing the check gives a **grant**: a row in `step_up_grants` for one user, one
session and one **scope**. The browser never holds it. Where money leaves, a
payee is added or access is given, the grant is for **one request**: this
amount, to this payee.

The decisions are in [ADR 0009](adr/0009-step-up-grants-on-the-server.md), and
why a code is for one payment in
[ADR 0023](adr/0023-a-code-approves-one-payment.md).

## Scopes

From `src/domain/step-up/policy.ts`:

| Scope                      | A grant lasts | Covers                           |
| -------------------------- | ------------- | -------------------------------- |
| `withdrawal:create`        | 300 seconds   | The one request it was asked for |
| `destination:add`          | 300 seconds   | The one request it was asked for |
| `api_key:create`           | 300 seconds   | Every write in the window        |
| `api_key:rotate`           | 300 seconds   | Every write in the window        |
| `security:change`          | 600 seconds   | Every write in the window        |
| `ops:hold:release`         | 300 seconds   | The one request it was asked for |
| `ops:role:assign`          | 300 seconds   | The one request it was asked for |
| `ops:outbox:switch`        | 600 seconds   | Every write in the window        |
| `ops:transfer:resolve`     | 300 seconds   | The one request it was asked for |
| `ops:order:resolve`        | 300 seconds   | The one request it was asked for |
| `ops:recon:resolve`        | 600 seconds   | Every write in the window        |
| `ops:outbox:requeue`       | 300 seconds   | The one request it was asked for |
| `webhook:manage`           | 300 seconds   | Every write in the window        |
| `passkey:add`              | 300 seconds   | The next write, whichever it is  |
| `backup_codes:renew`       | 300 seconds   | The next write, whichever it is  |
| `ops:travel-rule:approve`  | 300 seconds   | The one request it was asked for |
| `ops:approval:decide`      | 300 seconds   | The one request it was asked for |
| `ops:limits:change`        | 300 seconds   | The one request it was asked for |
| `ops:customer:freeze`      | 300 seconds   | The one request it was asked for |
| `ops:customer:unfreeze`    | 300 seconds   | The one request it was asked for |
| `ops:second-factor:remove` | 300 seconds   | The one request it was asked for |

A grant for one request, or for the next write, is spent by it. Scopes with a
window are for settings, keys and switches, which come in groups and move no
money. A passkey or a set of backup codes is a new way in, so each takes a code
of its own.

| Route                                                          | Scope                      |
| -------------------------------------------------------------- | -------------------------- |
| `POST /api/v1/me/sessions/revoke-others`                       | `security:change`          |
| `POST /api/v1/me/passkeys/options`                             | `passkey:add`              |
| `POST /api/v1/me/passkeys/{passkeyId}/remove`                  | `security:change`          |
| `POST /api/v1/me/backup-codes`                                 | `backup_codes:renew`       |
| `POST /api/v1/withdrawals`                                     | `withdrawal:create`        |
| `POST /api/v1/destinations`                                    | `destination:add`          |
| `POST /api/ops/v1/users/{userId}/roles`                        | `ops:role:assign`          |
| `POST /api/ops/v1/holds/{holdId}/release`                      | `ops:hold:release`         |
| `POST /api/ops/v1/travel-rule/{transferId}/approve`            | `ops:travel-rule:approve`  |
| `POST /api/ops/v1/approvals/{approvalId}/approve`              | `ops:approval:decide`      |
| `POST /api/ops/v1/transfers/{transferId}/resolve`              | `ops:transfer:resolve`     |
| `POST /api/ops/v1/customers/{customerId}/level`                | `ops:limits:change`        |
| `POST /api/ops/v1/orders/{orderId}/cancel-at-broker`           | `ops:order:resolve`        |
| `POST /api/ops/v1/customers/{customerId}/freeze`               | `ops:customer:freeze`      |
| `POST /api/ops/v1/customers/{customerId}/unfreeze`             | `ops:customer:unfreeze`    |
| `POST /api/ops/v1/customers/{customerId}/second-factor/remove` | `ops:second-factor:remove` |
| `POST /api/ops/v1/reconciliation/breaks/{breakId}/resolve`     | `ops:recon:resolve`        |
| `POST /api/ops/v1/outbox/events/{eventId}/requeue`             | `ops:outbox:requeue`       |
| `PUT /api/ops/v1/switches/{key}`                               | `ops:outbox:switch`        |
| `POST /api/ops/v1/api-keys`                                    | `api_key:create`           |
| `POST /api/ops/v1/api-keys/{keyId}/rotate`                     | `api_key:rotate`           |
| `POST /api/ops/v1/webhooks`                                    | `webhook:manage`           |
| `POST /api/ops/v1/webhooks/{endpointId}/rotate-secret`         | `webhook:manage`           |

Rejecting a hold or a record, declining a request, removing an address and
revoking an API key take no code. Each only stops something, and a revoke has to
work at once, also for someone whose authenticator is out of reach. Identity
reviews and polling a conversion again take none because they move no money.

## The flow

```mermaid
sequenceDiagram
    actor Person
    participant UI as Browser
    participant API as Route built by defineRoute
    participant DB as Postgres

    Person->>UI: Presses Send 5.00 ACUSD
    UI->>API: POST withdrawals, Idempotency-Key K
    API->>DB: No grant for this request. Roll back, key K is free
    API-->>UI: 403 STEP_UP_REQUIRED with the scope
    UI->>Person: Shows 5.00 ACUSD and who gets it, asks for the code
    UI->>API: POST step-up/verify with the scope, the request and the code
    API->>DB: Insert the grant with the digest, and an audit row
    API-->>UI: 200 with the expiry of the grant
    UI->>API: POST withdrawals, Idempotency-Key K again
    API->>DB: Spend the grant, lock the amount, store the answer. Commit
    API-->>UI: 201 with a transfer that is processing
```

- **The first request changes nothing.** The withdraw form knows what it is
  about to send, so it asks for the code first and skips it.
- **The verify response holds no token,** only the expiry. There is nothing in
  it to steal.
- **The grant and the write commit together.** If the write fails, the grant is
  not spent, and the same request goes through without a new code.

## What a code for one request covers

Everything the request says. Whoever asks for the code sends the request along,
as it will be sent:

```json
{
  "scope": "withdrawal:create",
  "request": {
    "body": {
      "amount": "5.00",
      "destinationId": "0198c1a0-0000-7000-8000-000000000001"
    }
  },
  "method": "totp",
  "code": "418207"
}
```

The verify route reads `request` with the contract of the route the scope guards
and stores its SHA-256 with the grant (`request_digest`). When the request
arrives, the guard works the digest out again from what the handler is about to
get. A field the contract drops changes nothing, and any other difference does:
`5.0` is not `5.00`.

| A code for 5.00 ACUSD to My wallet, and then                  | What happens                         |
| ------------------------------------------------------------- | ------------------------------------ |
| 5.00 ACUSD to My wallet                                       | It is sent, and the code is spent    |
| The same again                                                | 403 `STEP_UP_REQUIRED`               |
| The same with the same `Idempotency-Key`                      | The stored answer. Nothing is sent   |
| 6.00 ACUSD, or another address, or another session            | 403 `STEP_UP_REQUIRED`               |
| 5.00 ACUSD to My wallet, after a send that did not go through | It is sent. No new code is asked for |

`request.params` holds what the path names, such as `holdId`. A decision in the
console carries the record's `expectedVersion`, so a code for a hold is for the
hold as the reviewer saw it. A scope of this kind guards one route, and that
route takes no query.

## On the server

Name the scope in the contract, `stepUp: 'withdrawal:create'`, and that is all.
`defineRoute` calls the guard inside the transaction of the write, and a test
fails if any other code calls it or spends a grant.

Every missing, expired, spent or foreign grant is the same 403
`STEP_UP_REQUIRED`, so the answer says nothing about the grants there are. If
the grant cannot be read it is 503 `STEP_UP_UNAVAILABLE`, and an API key gets
400 `STEP_UP_NOT_SUPPORTED`.

### Verifying

`POST /api/v1/step-up/verify` asks the `AuthAdapter` whether the proof holds.

- **A code works once.** The grant records its time step under a unique index,
  so two protected actions within 30 seconds need two codes.
- **Ten tries in ten minutes,** each failure with an audit row. No other
  endpoint accepts a code inside a session
  ([ADR 0008](adr/0008-auth-behind-an-adapter.md)).
- **A backup code is no proof here.** It signs its owner in and approves nothing
  ([recovery](auth/recovery.md)).

### Verifying with a passkey

`POST /api/v1/step-up/passkey/options` stores a challenge for this user, session
and scope, good for two minutes. The challenge is 32 random bytes followed by
the digest of the request, so what the device signs holds the amount and the
payee.

The verify route takes the answer with `method: 'passkey'`. It deletes the
challenge first, on a connection of its own, so a challenge is good for one try
even when the request rolls back. The answer has to come from this site's
origin, from a passkey of this user, with the device's word that it checked the
person, and with a use counter that did not go back. The grant counts from when
the challenge was made ([ADR 0016](adr/0016-passkeys.md)).

### The kill switch

`STEP_UP_ENFORCEMENT=off` lets protected requests through without a grant. It is
for an outage of the second factor itself.

- It is an environment variable, so it takes a deploy and cannot be done from
  inside the app.
- Every request it lets through writes an audit row at `critical`. The console
  shows a banner on every page, and the server warns at boot.
- An API key is still refused, a second approval still needs two people, and no
  passkey enrolment can start: one added without a check would still work after
  the switch is back on.

What went through while it was off:

```sql
SELECT at, actor_id, entity_id AS operation, after->>'scope' AS scope
  FROM audit_log
 WHERE action = 'auth.step_up.bypassed'
 ORDER BY id;
```

## In the browser

The code is in `src/lib/auth`.

**A button.** `sendWrite` sends the request, prompts when the server asks, and
sends it once more under the same key:

```ts
const scope = stepUpScopeFor('/api/v1/me/sessions/revoke-others', 'post')

const result = await sendWrite({
  keys, // from createIdempotencyKeys()
  request: {},
  scope,
  send: (header) =>
    api.POST('/api/v1/me/sessions/revoke-others', { params: { header } }),
})
```

`stepUpScopeFor` reads the generated list of protected routes, so this line
stops compiling when the route loses its scope. A challenge for another scope is
not followed. Closing the dialog throws `StepUpCancelledError`, and the key is
kept.

**A form.** `useStepUpForm` validates, asks for the code, and then sends.
`asksFor` returns the request and the words of the dialog. See
`src/components/transfers/WithdrawForm.tsx`.

**The dialog starts with the payment.** Pass a `StepUpApproval`, or it says only
"Verify it is you":

```ts
{
  title: 'Send 5.00 ACUSD',
  facts: [{ label: 'To', value: 'My wallet, 0x600d...0001' }],
}
```

The browser remembers, in memory, what it verified for and until when, so a
second action inside a window opens no dialog. It is a note and not a
credential: if it is wrong, the server asks.

## Trying it

As Jordan Lee, open `/app/settings/security` and press **Sign out other
sessions**. The first request in the network panel is a 403. Type the code from
`pnpm persona:code jordan`, and the same request goes out again with the same
`Idempotency-Key`. Press the button again, and there is no dialog: that grant
covers ten minutes. At `/app/withdraw` every send asks.

## With another provider

Auth0 and Clerk prove the second factor on their own screen. Replace
`StepUpProvider` with a `StepUpUi` that opens it and then posts
`{ scope, request, method: 'provider' }` to the verify route. Evidence can be
minutes old when it arrives: a grant counts from the verification, and evidence
older than the window of the scope gives nothing. The provider's screen does not
show the amount unless you make it ([Auth0](auth/auth0.md),
[Clerk](auth/clerk.md)).
