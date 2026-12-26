# Step-up

Some actions ask for a fresh second factor, even from a person who is
already signed in. That is step-up. This page is the flow from the click
to the write. The decisions behind it are in
[ADR 0009](adr/0009-step-up-grants-on-the-server.md), and why a code is
for one payment in
[ADR 0023](adr/0023-a-code-approves-one-payment.md).

## The idea

- Passing the check gives a **grant**: a row in `step_up_grants` for
  one user, one session and one **scope**. The browser never holds it.
- Where money leaves, an address is added or somebody gets access, the
  grant is for **one request**: this amount, to this payee. Another
  amount is another request, and needs a code of its own.
- A route that needs step-up names its scope in its contract.
  `defineRoute` lets the request through only if a live grant covers it.
- A missing grant is not an error to show. The server answers 403 with
  the code `STEP_UP_REQUIRED`, the browser asks for a code, and the same
  request goes out again.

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

A grant for one request, or for the next write, is spent by it.

- **One request** where money can leave, a payee is added or access is
  given: a withdrawal, an address, the release of a hold, the resolve of
  a transfer or an order, a Travel Rule approval, a change of roles or of
  how much a customer may move, freezing an account or asking to let it
  go on, putting stopped background work back, which can send a payment
  on, and the approval of what another person asked for
  ([flows/second-approval.md](flows/second-approval.md)).
- **The next write** for a passkey. It is a new way in, so each one has
  a verification of its own. There is nothing to name before the device
  has made it.
- **Every write in the window** for settings, keys, webhook endpoints
  and the switches of background work. They come in groups and move no
  money.

## What a code for one request covers

Everything the request says. Whoever asks for the code sends the request
along, as it will be sent:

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

`request` has `params` for what the path names, such as `holdId`, and
`body`.

1. The verify route reads `request` with the contract of the route the
   scope guards. A request that route would not take is a 422 that names
   the field, and so is none at all. The code is not used up by either.
2. It writes the SHA-256 of what it read, and of the name of the
   operation, into the grant (`request_digest`).
3. When the request arrives, the guard works the digest out again, from
   what the handler is about to get, and looks for a grant that has it.

Both are read by the same function
([`read-request.ts`](../src/server/http/read-request.ts)), so a field the
contract drops changes nothing, and any other difference does: `5.0` is
not `5.00`. The browser is never asked whether two requests are the same.

| A code for 5.00 ACUSD to My wallet, and then                  | What happens                         |
| ------------------------------------------------------------- | ------------------------------------ |
| 5.00 ACUSD to My wallet                                       | It is sent, and the code is spent    |
| The same again                                                | 403 `STEP_UP_REQUIRED`               |
| The same with the same `Idempotency-Key`                      | The stored answer. Nothing is sent   |
| 6.00 ACUSD to My wallet                                       | 403 `STEP_UP_REQUIRED`               |
| 5.00 ACUSD to another address                                 | 403 `STEP_UP_REQUIRED`               |
| 5.00 ACUSD to My wallet, from another session                 | 403 `STEP_UP_REQUIRED`               |
| 5.00 ACUSD to My wallet, after a send that did not go through | It is sent. No new code is asked for |

An address on the list is added and removed, and never changed, so its id
names one payee. A decision on a record in the console carries the
record's `expectedVersion`, so a code for a hold is for the hold as the
person saw it.

A scope of this kind guards one route, and that route takes no query. A
test keeps both true
([`step-up-target.test.ts`](../src/server/auth/step-up-target.test.ts)).

These routes use step-up in this version:

| Route                                                          | Scope                      | What it does                                                   |
| -------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------- |
| `POST /api/v1/me/sessions/revoke-others`                       | `security:change`          | Signs out the person's other places                            |
| `POST /api/v1/me/passkeys/options`                             | `passkey:add`              | Starts adding a passkey, one code per passkey                  |
| `POST /api/v1/me/passkeys/{passkeyId}/remove`                  | `security:change`          | Removes a passkey                                              |
| `POST /api/v1/me/backup-codes`                                 | `backup_codes:renew`       | Makes new backup codes, one code per set                       |
| `POST /api/v1/withdrawals`                                     | `withdrawal:create`        | Sends money out, one code per send                             |
| `POST /api/v1/destinations`                                    | `destination:add`          | Adds an address to send ACUSD to                               |
| `POST /api/ops/v1/users/{userId}/roles`                        | `ops:role:assign`          | Changes a member of staff's roles                              |
| `POST /api/ops/v1/holds/{holdId}/release`                      | `ops:hold:release`         | Releases a screening hold                                      |
| `POST /api/ops/v1/travel-rule/{transferId}/approve`            | `ops:travel-rule:approve`  | Approves a Travel Rule record, which sends a withdrawal on     |
| `POST /api/ops/v1/approvals/{approvalId}/approve`              | `ops:approval:decide`      | Approves what another person asked for, and does it            |
| `POST /api/ops/v1/transfers/{transferId}/resolve`              | `ops:transfer:resolve`     | Resolves a parked transfer, one code per write                 |
| `POST /api/ops/v1/customers/{customerId}/level`                | `ops:limits:change`        | Changes how much a customer may move, one code per change      |
| `POST /api/ops/v1/orders/{orderId}/cancel-at-broker`           | `ops:order:resolve`        | Ends a stuck order at the broker, one code per write           |
| `POST /api/ops/v1/customers/{customerId}/freeze`               | `ops:customer:freeze`      | Freezes an account, one code per account                       |
| `POST /api/ops/v1/customers/{customerId}/unfreeze`             | `ops:customer:unfreeze`    | Asks a second person to let a frozen account go on             |
| `POST /api/ops/v1/customers/{customerId}/second-factor/remove` | `ops:second-factor:remove` | Asks a second person to take a second factor away              |
| `POST /api/ops/v1/reconciliation/breaks/{breakId}/resolve`     | `ops:recon:resolve`        | Ends a difference with the bank. It moves no money             |
| `POST /api/ops/v1/outbox/events/{eventId}/requeue`             | `ops:outbox:requeue`       | Puts a dead outbox event back in the queue                     |
| `PUT /api/ops/v1/switches/{key}`                               | `ops:outbox:switch`        | Turns the emergency stop or the pause of one handler on or off |
| `POST /api/ops/v1/api-keys`                                    | `api_key:create`           | Makes an API key for the partner API                           |
| `POST /api/ops/v1/api-keys/{keyId}/rotate`                     | `api_key:rotate`           | Gives an API key a new secret                                  |
| `POST /api/ops/v1/webhooks`                                    | `webhook:manage`           | Adds a webhook endpoint                                        |
| `POST /api/ops/v1/webhooks/{endpointId}/rotate-secret`         | `webhook:manage`           | Gives a webhook endpoint a new signing secret                  |

Removing an address, rejecting a hold and rejecting a Travel Rule record
need no code, and neither does declining a request: none lets money out. Asking again about a record needs
none either: the rules decide anew. Deciding an identity review and polling a conversion again
need none either: neither moves money (see [ops.md](ops.md)).
Revoking an API key, pausing a webhook endpoint and sending a webhook
again need none: each one stops something or repeats what was sent, and
a revoke has to work at once, even for someone whose authenticator is
out of reach. `src/lib/api/step-up-routes.gen.ts` is generated from the
contracts and is the list the browser uses. A test keeps both tables of
this page in step with the code.

## The flow

```mermaid
sequenceDiagram
    actor Person
    participant UI as Browser
    participant API as Route built by defineRoute
    participant Guard as requireStepUp
    participant Auth as AuthAdapter
    participant DB as Postgres

    Person->>UI: Presses Send 5.00 ACUSD
    UI->>API: POST withdrawals with Idempotency-Key K
    API->>DB: Begin, claim key K
    API->>Guard: Is there a grant for this request?
    Guard->>DB: Read step_up_grants by its digest
    DB-->>Guard: None
    API->>DB: Roll back, key K is free again
    API-->>UI: 403 STEP_UP_REQUIRED with the scope

    UI->>Person: Dialog shows 5.00 ACUSD and who gets it, and asks for the code
    Person->>UI: Types the code
    UI->>API: POST step-up/verify with the scope, the request and the code
    API->>API: Read the request with the contract of its route
    API->>Auth: stepUp.verify
    Auth-->>API: Evidence, totp, verified now, time step T
    API->>DB: Insert the grant with the digest, and an audit row
    API-->>UI: 200 with the expiry of the grant

    UI->>API: POST withdrawals with Idempotency-Key K again
    API->>DB: Begin, claim key K
    API->>Guard: Is there a grant for this request?
    Guard->>DB: Find it by the digest, and spend it
    DB-->>Guard: Grant
    API->>DB: Lock the amount, audit row, store the answer under K
    API->>DB: Commit
    API-->>UI: 201 with a transfer that is processing
    UI->>Person: The page of the transfer
```

The withdraw form knows what it is about to send. It asks for the code
first, and the refused request at the top does not happen.

What to notice:

- **The first request changes nothing.** It is rolled back, and its
  idempotency key is free again, which is why the second request can use
  the same one.
- **The verify response holds no token.** It says when the grant
  expires and whether it is single use. There is nothing in it to steal.
- **The second request is the first one again**, with the same key. If
  its response is lost and the browser sends it a third time, the answer
  comes from the idempotency record, and the write does not run twice.
- **The grant and the write commit together.** If the write fails, the
  grant is not spent and the person can send the same again without
  verifying again.

## On the server

A route gets step-up by naming a scope in its contract:

```ts
export const revokeOtherSessionsContract = defineContract({
  operationId: 'revokeOtherSessions',
  method: 'POST',
  path: '/api/v1/me/sessions/revoke-others',
  stepUp: 'security:change',
  idempotent: true,
  // ...
})
```

That is all. The handler does not check anything. `defineRoute` calls
`requireStepUp(scope)` inside the transaction of the write, and a test
fails if any other code calls the guard or spends a grant.

What the guard answers:

| Situation                                                      | Answer                      |
| -------------------------------------------------------------- | --------------------------- |
| A live grant for this user and session that covers the request | The request goes through    |
| No grant, an expired one, or one for another scope             | 403 `STEP_UP_REQUIRED`      |
| A grant for another request, where a code is for one           | 403 `STEP_UP_REQUIRED`      |
| A grant of another user, or of another session                 | 403 `STEP_UP_REQUIRED`      |
| A single-use grant that was already spent                      | 403 `STEP_UP_REQUIRED`      |
| The grant cannot be read                                       | 503 `STEP_UP_UNAVAILABLE`   |
| The credential is an API key                                   | 400 `STEP_UP_NOT_SUPPORTED` |

Every `STEP_UP_REQUIRED` reads the same, so it says nothing about the
grants there are. A grant belongs to the session that verified.
Signing in on another device does not inherit it.

### Verifying

`POST /api/v1/step-up/verify` takes a scope, the request the code is for
where the scope covers one, and a proof. It asks the `AuthAdapter`
whether the proof holds, and stores a grant if it does.

- With Better Auth the proof is an authenticator code. The app checks
  it against the stored secret itself (see
  [ADR 0008](adr/0008-auth-behind-an-adapter.md)).
- Someone with a passkey can use it instead of a code. See
  [below](#verifying-with-a-passkey).
- **A code works once.** The grant records the time step of the code,
  under a unique index. Sending the same code again, for the same scope
  or another, is refused. Two protected actions inside the same 30
  seconds therefore need two codes.
- A user can try ten times in ten minutes. Each failed try writes an
  audit row. This route is the only place a signed-in user with an
  authenticator can try a code. The auth provider's own endpoint for
  checking a code is served for sign-in, and refused inside a session. A
  backup code is no proof here: it signs somebody in, and approves nothing
  ([recovery](auth/recovery.md)). Its endpoints for showing the authenticator
  secret or turning the second factor off are not served at all (see
  [ADR 0008](adr/0008-auth-behind-an-adapter.md)).
- Evidence from a hosted provider can be minutes old when it arrives. A
  grant counts from the verification, so evidence that is older than the
  window of the scope gives nothing.

### Verifying with a passkey

1. `POST /api/v1/step-up/passkey/options` with the scope and the request
   stores a challenge for this user, this session and this scope, good
   for two minutes, and answers with what the browser needs. The
   challenge is 32 random bytes and, after them, the digest of the
   request.
2. The browser asks the person for a fingerprint, a face or a PIN, and
   the device signs the challenge. So what it signs holds the amount and
   the payee, and its answer for one payment is worth nothing for
   another.
3. The verify route takes the answer with `method: 'passkey'`. It
   deletes the challenge first, on a connection of its own, and then
   checks the answer. So a challenge is good for one try: a refusal
   rolls the request back and does not bring the challenge back, and of
   two requests that race for it one gets through.
4. The answer has to come from this site's origin and be signed for its
   host by a passkey of this user, with the device's word that it
   checked the person, and with a use counter that did not go back.
5. The grant counts from the moment the challenge was made. The answer
   does not say when the person gave it.

Closing the browser's prompt leaves the dialog open on the code. The
decisions are in [ADR 0016](adr/0016-passkeys.md).

### The kill switch

`STEP_UP_ENFORCEMENT=off` lets protected requests through without a
grant. It is for an outage of the second factor itself, when nobody can
verify.

- It is an environment variable, so changing it takes a deploy and
  cannot be done from inside the app.
- Every request it lets through writes an audit row with severity
  `critical` and the action `auth.step_up.bypassed`.
- The server prints a warning at boot, and the ops console shows a
  banner on every page, for as long as it is off.
- `GET /api/v1/me` reports it as `stepUpEnforced: false`. A form built
  with `useStepUpForm` then sends without asking for a code first, since
  the person may have no way to give one.
- An API key is still refused.
- No enrolment of a passkey can start. One added without a check would
  still work after the switch is back on. An enrolment that a code had
  already paid for can still finish, within its five minutes.

To find out what went through while it was off:

```sql
SELECT at, actor_id, entity_id AS operation, after->>'scope' AS scope
  FROM audit_log
 WHERE action = 'auth.step_up.bypassed'
 ORDER BY id;
```

Turn it back on as soon as the second factor works again.

## In the browser

Four pieces in `src/lib/auth`, and three components in the UI kit.

| Piece                 | What it does                                                             |
| --------------------- | ------------------------------------------------------------------------ |
| `step-up-ui.ts`       | The prompt as an interface. `StepUpProvider` implements it with a dialog |
| `step-up-store.ts`    | Remembers, in memory, what the person verified for                       |
| `with-step-up.ts`     | `withStepUp`, `ensureStepUp` and `approving`                             |
| `use-step-up-form.ts` | A form whose submit is behind step-up                                    |
| `StepUpButton`        | A button that shows a code will be asked for                             |
| `StepUpDialog`        | The dialog: what is approved, a passkey if there is one, the code field  |
| `OTPInput`            | The code field                                                           |

### What the dialog says

A code for one payment starts with the payment. The title is what it does
and how much, "Send 5.00 ACUSD". Under it, "To" with the name and the
short address, and then the code. A new address is shown whole, so that
each character can be checked. The words are a `StepUpApproval`:

```ts
{
  title: 'Send 5.00 ACUSD',
  facts: [{ label: 'To', value: 'My wallet, 0x600d...0001' }],
}
```

Without them the dialog says "Verify it is you" and names the scope. The
code covers the one request all the same.

### A button

`withStepUp` sends a request, prompts when the server asks, and sends
the request once more. `sendWrite` puts the idempotency key around it,
so both sends carry the same one:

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

`stepUpScopeFor` reads the generated allowlist. Its argument has to be a
route that needs step-up, so if the route is renamed or loses its scope,
this line stops compiling.

- The code is asked for the very request the server turned away. The API
  client keeps what it sent and hands it over with the error
  (`refusedRequest` in `src/lib/api/client.ts`), so nobody has to put it
  together a second time.
- A caller that knows what the request does puts `approving` around it,
  with the words for the dialog.
- The prompt appears once. A second challenge goes to the caller as an
  error.
- A challenge for a scope other than the one passed in is not followed.
  Only a route this build knows to be protected can make the app ask for
  a code.
- If the person closes the dialog, `StepUpCancelledError` is thrown and
  nothing is sent again. The idempotency key is kept, so pressing the
  button once more repeats the same request.

See `src/components/settings/OtherSessions.tsx`.

### A form

`useStepUpForm` runs a form in the order that wastes nobody's time:

1. **Validate.** A form with a mistake stops here, with field errors
   and no prompt.
2. **Verify.** If the browser knows of no live grant, the person is
   asked now, for the request and with the words `asksFor` returns.
   Closing the dialog stops here, and nothing was sent.
3. **Submit.** If the server still asks, because the grant ran out or
   was spent in another tab, the person is asked once more.

Its status becomes `success` only after the server answers. A form that
leaves `asksFor` out sends first, and is asked then. See
`src/components/transfers/WithdrawForm.tsx`.

### What the browser remembers

The store keeps the scope, the request a code was for and the expiry the
server reported. So a second action inside a window does not open the
dialog again. Nor does a payment that did not go through and is sent
again as it was. With another amount it does. Nothing of it is ever
written to `localStorage`, a cookie or the URL, and it is empty after a
reload.

It is a note, not a credential. If it is wrong, the server says
`STEP_UP_REQUIRED` and the person is asked. If it is cleared, the next
request simply goes out, and the server lets it through if the grant is
still alive.

## Trying it

```bash
docker compose up -d && pnpm db:migrate && pnpm db:seed
pnpm dev
```

1. Sign in at `/sign-in` as `jordan.lee@example.org` with the password
   the seed printed. For the code, run `pnpm persona:code jordan`.
2. Open `/app/settings/security` and press **Sign out other sessions**.
   In the network panel the first request is a 403 with
   `STEP_UP_REQUIRED`.
3. Run `pnpm persona:code jordan` again and type the code into the
   dialog. The same request goes out again, with the same
   `Idempotency-Key`, and answers 200.
4. Press the button again. There is no dialog: the grant covers ten
   minutes.
5. Open `/app/withdraw`, type an amount, choose an account and press the
   button. The dialog names both. In the network panel the body of
   `verify` holds the same request as the withdrawal after it.
6. Do it again. The dialog is there again, since that code was for one
   withdrawal.

To see the trail:

```sql
SELECT action, severity, after FROM audit_log ORDER BY id DESC LIMIT 5;
SELECT scope, request_digest, method, expires_at, consumed_at
  FROM step_up_grants;
```

## With another provider

Auth0 and Clerk prove the second factor on their own screen. The server
side stays as it is. In the browser, replace `StepUpProvider` with a
`StepUpUi` that opens the provider's screen and then posts
`{ scope, request, method: 'provider' }` to the verify route. The grant is
for that request, as with a code. The provider's own screen does not show
the amount unless you have it do so. See
[auth/auth0.md](auth/auth0.md) and [auth/clerk.md](auth/clerk.md).
