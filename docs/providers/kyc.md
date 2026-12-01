# Identity checks: the `kyc` provider

Before a customer can move money, someone checks who they are. A real
identity provider shows the person a page of its own, takes a photo of
a document and a selfie, compares them, screens the name and decides.
This app never sees the document. It opens a check, sends the person to
the provider's page, and asks for the result until there is one.

How the flow around it works is in
[docs/flows/onboarding.md](../flows/onboarding.md). How a kind of
provider is wired in general is in [the providers guide](README.md).

- The port: `src/server/providers/kyc/port.ts`
- The mock: `src/server/providers/kyc/mock.ts`
- The handle and the sandbox lookup: `src/server/providers/kyc/index.ts`
- The setting: `KYC_PROVIDER`, `mock` by default

## The port

```ts
export interface KycPort {
  createSession(input: KycSessionInput): Promise<KycSession>
  getResult(reference: string, now: Date): Promise<KycResult>
}
```

**`createSession`** opens a check for one submission of an application.
It gets the answers, the ids of the application and the customer, the
app's clock, and `key`, its idempotency key for this step.
It returns:

- `reference`, the provider's own id for the check. The app stores it
  and asks by it.
- `checkUrl`, where the person finishes the check. A page of the
  provider for a real one, a path in this app for the mock.
- `expiresAt`, when the provider closes a check nobody finished.

A second call with the same `key` must open nothing new and return the
first session. The step can run again after a crash, a retry or a
requeue, each time under whatever outbox event carries it, so the key
names the application and the submission, never the event:
`kyc-session:<applicationId>:<submission>`, from `providerKey` in
`src/server/providers/key.ts`. A new sending after a request for more
is a new submission, and opens a new check.

**`getResult`** says where a check stands at `now`. It can be asked any
number of times.

| `status`     | Meaning                                                 | The application goes to                    |
| ------------ | ------------------------------------------------------- | ------------------------------------------ |
| `pending`    | Not decided. `waitingFor` is `customer` or `provider`   | stays, or `checking` once it is `provider` |
| `approved`   | The check passed                                        | `approved`, and the customer is verified   |
| `needs_info` | The provider wants one more answer, named by `request`  | `needs_info`, or `in_review` (see below)   |
| `in_review`  | The provider cannot decide                              | `in_review`, for a member of staff         |
| `rejected`   | Declined, with a `reason` and `retryAllowed`            | `rejected`                                 |
| `expired`    | Nobody finished the check before the provider closed it | `expired`                                  |

An unknown reference is a `ProviderError` that is not retryable.

### Who calls it

Never a route. Two outbox handlers in `src/server/onboarding/checks.ts`:

- `kyc_application.submitted` calls `createSession` with the key
  `kyc-session:<applicationId>:<submission>`.
- `kyc_application.check_due` calls `getResult`. The `onboarding.check`
  sweeper appends that event when a check is due to be asked about
  again.

A failure that is worth another try is thrown, and the outbox retries
the event with a growing wait. A failure that is final closes the
application as `expired`, so the person can start again.

### The provider's reasons

A provider gives a reason for a decline, and a failed call carries a
code. A real provider may use its own codes or a sentence, and the
columns that hold a reason (the application's `outcome_reason` and the
transitions log) take only reason codes. So every reason is mapped
first, by `reasonFromProvider` in `src/server/onboarding`:

- A decline reason in `DECLINE_REASONS`, or a failure code of
  `PROVIDER_ERROR_CODES`, is stored as it is.
- Anything else is stored as `PROVIDER_REJECTED`, and the provider's
  own words go in the move's `detail` as `providerReason`, cut to 200
  characters, for staff. The ops view of one application
  (`GET /api/ops/v1/kyc/applications/{applicationId}`) shows them on
  each move as `providerReason`. No customer route carries them.

The customer is told none of the provider's words. A decline reason
reaches them only when it is one of the product's that they may hear.

A request for one more thing works the same way. The product asks only
what it has a question for (`INFO_REQUESTS`). A request outside that
list cannot be asked of the person, and the column that holds it takes
only the product's requests. So the application goes to `in_review`
with the reason `INFO_REQUEST_UNKNOWN`, the request goes in the move's
`detail` as `providerReason`, and a member of staff decides with the
provider. The person sees that a reviewer is looking at their
application.

## The mock

The mock looks at nothing. Its hosted page is a page of this app,
`/app/onboarding/check/[reference]`, with a panel that says plainly that
it is a sandbox. The visitor picks how the check ends:

| Pick                      | Outcome         | What happens                                                                               |
| ------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| Approve                   | `approve`       | The check passes and the customer is verified.                                             |
| Ask for one more thing    | `request_info`  | The check asks one more question. The customer answers it and sends the application again. |
| Send to a reviewer        | `refer`         | The check cannot decide. A member of staff approves or rejects it by hand.                 |
| Decline, with another try | `decline_retry` | The check fails for a reason the customer can fix, and a new application may follow.       |
| Decline for good          | `decline_final` | The check fails, and no new application is taken.                                          |
| Let it expire             | `expire`        | The check is never finished and runs out of time. A new application may follow.            |

The table is printed by `sandboxOutcomesMarkdown()` from the list the
mock and the page read, in `src/domain/onboarding/sandbox.ts`.

How it behaves:

- **It keeps its sessions** in `mock_provider_records` through
  `mockStore('kyc')`, outside the caller's transaction, as a vendor
  keeps what it was handed. A repeated `createSession` under one key
  returns the first session.
- **The pick is the person's action on the provider's side.** It is
  made through `POST /api/v1/onboarding/sandbox/{reference}`, which
  writes to the mock's store and to nothing of the application. The
  application learns the result the way it would from a real provider:
  by asking.
- **The first pick stands.** A second one, or one after the session
  closed, is refused with `KYC_CHECK_NOT_OPEN`.
- **The answer takes time.** Until the pick, the check is `pending`,
  waiting for the customer. After it, it is `pending`, waiting for the
  provider, for `MOCK_SETTLE_SECONDS` (20 by default), and then the
  outcome. Worked out from the stored times and the clock it is
  handed, so nothing sleeps and a test moves its clock.
- **Letting it expire is not finishing it.** After that pick the check
  stays `pending`, waiting for the customer, as one nobody finished
  would. After the same wait it answers `expired`, and the sandbox
  page reads it as closed. So the application goes from
  `hosted_check` to `expired` and never reads as a finished check.
- **A session closes after 30 minutes** without a pick, and then
  answers `expired`.
- **It declines with codes from the product's list:**
  `DOCUMENT_UNREADABLE` with another try, and `OUTSIDE_RISK_POLICY`
  for good. The first is a reason the customer is told. The second
  stays inside.
- **It asks for one thing only:** `expected_activity`, how much the
  person expects to move each month.
- **The sandbox page exists only with the mock.** With another adapter
  selected, the page and its route answer 404, because the person goes
  to the provider's own page.

## A real adapter

Add the name to `kyc` in `PROVIDER_ADAPTERS`, write the adapter next to
the mock and add its factory to the `defineProvider` call, as in
[the providers guide](README.md#adding-a-real-adapter). For this kind
in particular:

- Send the answers the provider needs, and `key` as its idempotency
  key. If it has none, keep a map from key to session on your side
  before you call it.
- Return the provider's hosted page as `checkUrl`, with the return
  address set to `/app/onboarding`.
- Map every result to the six statuses above. Pass the provider's
  decline reason as it comes: one the product does not know is stored
  as `PROVIDER_REJECTED`, with the provider's words beside it (see "The
  provider's reasons"). To store it as itself and give it words, add it
  to `DECLINE_REASONS`.
- A real provider also calls back when a check is decided. Webhooks
  arrive in a later milestone. Until then the sweeper asks, and it
  stays as the fallback.
- What the provider holds about the person is personal data, on its
  side and in anything it sends back. Store the reference and the
  outcome, not the document or the face.
