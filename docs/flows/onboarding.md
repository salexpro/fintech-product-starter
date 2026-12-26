# Onboarding: verifying a customer's identity

A new customer can look around and cannot move money until their
identity is verified (see the eligibility rules in
`src/domain/eligibility`). Onboarding is how they get there: a few
questions, an identity check with a provider, and a decision. The
moment the decision is an approval, the customer is verified, in the
same transaction, and deposits, withdrawals, trades and conversions
open up.

- The rules: `src/domain/onboarding`
- The server side: `src/server/onboarding`
- The provider: `src/server/providers/kyc`, described in
  [docs/providers/kyc.md](../providers/kyc.md)
- The table: `kyc_applications` in `src/server/db/schema/kyc.ts`
- The pages: `/app/onboarding` and the mock's check at
  `/app/onboarding/check/[reference]`

This page is about a person. The first question of `/app/onboarding` is
who the account is for, and a business goes on in
[business onboarding](business-onboarding.md).

## What the person is asked

Every answer is a choice from a fixed list:

- the country they live in, from a short list
- their employment status
- where their money comes from
- whether they are a politically exposed person, yes or no
- only when a check asks for it: how much they expect to move each
  month

The name on the application is the one they signed in with. There is
no free text, no date of birth, no address and no document, and the
database holds each answer to its list with a CHECK.

That is on purpose. This app runs as a public demo, and a demo must not
collect what its visitors type about themselves.

**A real product collects much more**, as the law of each country where
it operates requires: a full name and date of birth, an address, a
nationality, a tax number, a document and a selfie, and sometimes proof
of where the money comes from. All of it is personal data, and some of
it is sensitive. It needs a lawful basis to collect, a retention period
after the customer leaves, encryption at rest, access that is logged
and limited to the people who need it, and a way to erase what may be
erased. Keep it out of the audit log and the transitions log, which
cannot be edited: store an id there and the data somewhere it can be
deleted.

## The application's states

These are the product's own states, for the database, the background
work and staff. The machine is `applicationMachine` in
`src/domain/onboarding/application.ts`.

```mermaid
stateDiagram-v2
  [*] --> draft: the person starts
  draft --> submitted: the person sends
  submitted --> hosted_check: the check is opened
  submitted --> expired: the provider refused to open one
  hosted_check --> checking: the person finished the check
  hosted_check --> approved
  hosted_check --> needs_info
  hosted_check --> in_review
  hosted_check --> rejected
  hosted_check --> expired: nobody finished it in time
  checking --> approved
  checking --> needs_info: the provider asks one more thing
  checking --> in_review: the provider cannot decide, or asks what the product cannot
  checking --> rejected
  checking --> expired: no answer within seven days
  needs_info --> submitted: the person answers and sends again
  in_review --> approved: a reviewer approves
  in_review --> rejected: a reviewer rejects
  approved --> [*]
  rejected --> [*]
  expired --> [*]
```

- `hosted_check` can end in any outcome directly, because the result
  can be ready by the first time the provider is asked.
- A customer has at most one application that is not `approved`,
  `rejected` or `expired`. The routes keep to that, and a partial unique
  index on `kyc_applications` holds it for two requests that arrive at
  the same moment.
- A new application may follow a decline that allows it, and always
  follows an expiry. A decline for good takes no new application.
- Whether a decline allows another try comes from its reason: a
  document that could not be read can be sent again, suspected fraud
  cannot.
- A provider that asks for one more thing the product has no question
  for sends the application to `in_review`, with the reason
  `INFO_REQUEST_UNKNOWN` and the provider's request in the move's
  detail for staff. A reason the product does not know is stored as
  `PROVIDER_REJECTED`, with the provider's words beside it. See
  [the provider's reasons](../providers/kyc.md#the-providers-reasons).

## What the person is shown

A person does not need nine internal states. They need to know what is
going on, whether it is their turn, and what they can do next.
`onboardingStatusOf` in `src/domain/onboarding/status.ts` works out one
of nine statuses from the customer record and their latest application.
A verified customer is `approved` whatever is on file, which also
covers a customer verified without an application, as the seeded one
is.

| Status               | When                                          | What they can do                 | The page asks again     |
| -------------------- | --------------------------------------------- | -------------------------------- | ----------------------- |
| `not_started`        | No application yet                            | Start                            | No                      |
| `in_progress`        | A draft, or a check that waits for the person | Continue: the form, or the check | While the check is open |
| `being_checked`      | Sent, and the provider has the next step      | Nothing                          | Yes                     |
| `more_needed`        | The check asked one more question             | Answer it and send again         | No                      |
| `with_reviewer`      | A member of staff decides                     | Nothing                          | Yes                     |
| `approved`           | Verified                                      | Everything                       | No                      |
| `declined_can_retry` | Declined, and a new application may follow    | Start again                      | No                      |
| `declined_final`     | Declined for good                             | Nothing                          | No                      |
| `expired`            | The check was not finished in time            | Start again                      | No                      |

Where the page asks again, it asks every 2 seconds for the first
minute after the last step of the timeline, then every 30 seconds until
ten minutes, then once a minute (`pollInterval` in
`src/lib/api/polling.ts`), and also when the person comes back to the
tab. A review that takes days costs one request a minute per open tab.
It stops on an answer that asking again would not change, such as a
session that ended, and a poll that fails keeps the card on screen with
a small notice.

The words for each are in `ONBOARDING_STATUS_COPY`. The reason for a
decline is shown only when it is one the person may hear
(`CUSTOMER_DECLINE_REASON_COPY`). Reasons such as suspected fraud stay
inside: telling a person helps nobody but a fraudster.

The timeline on the page is built from the transitions log with
`describeApplicationMove`. It carries fixed words per state and nothing
of the row: no reason code, no reviewer, no provider reference. The
steps still ahead are added after it, as `upcoming`.

## How it moves

```text
the person         the API                   the outbox and the sweeper        the provider
----------         -------                   --------------------------        ------------
sends answers  ->  submit: draft->submitted
                   appends kyc_application.submitted
                   answers "being checked"
                                         ->  handler: createSession(key)            -> opens a check
                                             submitted->hosted_check, next_attempt_at
finishes the check on the provider's page ---------------------------------------->  keeps the pick
                                             sweeper onboarding.check: the row is due,
                                             attempt + 1, appends kyc_application.check_due
                                         ->  handler: getResult                     -> pending, then
                                             hosted_check->checking->approved          the outcome
                                             and verifyCustomer, in one transaction
polls GET      ->  approved
```

1. **The writes.** `PUT /api/v1/onboarding/draft` saves the answers and
   sends nothing. `POST /api/v1/onboarding/submit` saves them and sends
   the application, in one transaction with its transition, an audit
   row and the outbox event. It answers `being_checked` and never an
   outcome. It then kicks background work. Both take an idempotency
   key, and a replay of a send whose application has since been
   declined or has expired answers `IDEMPOTENCY_RESOURCE_CLOSED`.
   A draft may be saved in part: a question not answered yet is
   stored as null, and only a sending needs every answer. The
   database holds every application past `draft` to that with
   `kyc_applications_sent_answers_check`. After a check asked for one
   more thing, a save needs every answer of the first form too.
2. **Opening the check.** The handler of
   `kyc_application.submitted` locks the application, returns if it has
   moved on, and calls `createSession`. Its idempotency key names the
   application and the submission, `kyc-session:<applicationId>:<submission>`,
   never the event: a retry, a requeue or a run after a crash, under any
   event, reaches the same check.
3. **Asking for the result.** The `onboarding.check` sweeper picks due
   applications in `hosted_check` and `checking` with
   `FOR UPDATE SKIP LOCKED`, pushes `next_attempt_at` forward, counts
   the attempt and appends `kyc_application.check_due`, keyed by
   submission, state and attempt. Its handler calls `getResult` under
   the outbox's lock on the application. It asks every 3 seconds at
   first, then every 15, then every minute, and starts fast again once
   the person has finished their part.
4. **The deadline.** Seven days after a sending, the flow stops asking.
   The sweeper keeps that deadline itself: a due application sent
   longer ago is closed as `expired` with `CHECK_TIMED_OUT` in the
   sweeper's own transaction, and no poll is queued. The sweeper leaves
   an application alone while one of its outbox events is unfinished.
   One that is past the deadline that way waits for a person and is
   counted in the run's `stuck` (see the
   [runbook on stuck background work](../runbooks/stuck-background-work.md)).
5. **The decision.** An approval moves the application and calls
   `verifyCustomer` in the same transaction, so what the customer may do
   changes with the state and never before or after it.
6. **Reading.** `GET /api/v1/onboarding` returns the status, the latest
   application and its timeline, and kicks background work while the
   application waits for it. The page asks again while the status is
   one that someone else can change, and stops once it is not.

Due is measured against the app's clock, the one routes and the mock
read, so a test that moves the clock moves the whole flow.

## Staff

An application the provider cannot decide waits for a reviewer, at
`/ops/kyc` and `/ops/kyc/[applicationId]`. The screens, the gate and
why a decision asks for no fresh code are in
[ops.md](../ops.md#identity-reviews). The API:

| Route                                                        | Permission       | Who holds it             |
| ------------------------------------------------------------ | ---------------- | ------------------------ |
| `GET /api/ops/v1/kyc/applications`                           | `ops:kyc:read`   | reviewer, admin, auditor |
| `GET /api/ops/v1/kyc/applications/{applicationId}`           | `ops:kyc:read`   | reviewer, admin, auditor |
| `POST /api/ops/v1/kyc/applications/{applicationId}/decision` | `ops:kyc:decide` | reviewer, admin          |

- The list is the queue by default: applications in review, the
  longest waiting first. It also shows one other state, or all of them,
  the newest first, and finds one application by its exact id, a page
  at a time.
- One application comes with every move, its reason code and who made
  it, and the provider's own words as `providerReason` when they were
  not a code the product knows. The card and its moves are read at one
  moment.
- The person an application is about never sees it in ops, whatever
  their role, the auditor included. The queue leaves their own
  application out, and the read by its id answers 404 `NOT_FOUND`, as
  for an id that does not exist. They could otherwise read the decline
  reason and the provider's words, which a customer must never be told.
  Holds follow the same rule.
- A decision is `approve`, or `reject` with a reason from
  `DECLINE_REASONS`. It carries the `expectedVersion` the reviewer saw.
  The row is locked, and an old copy is refused with `STALE_RECORD`. An
  application that is not in review answers
  `KYC_APPLICATION_NOT_IN_REVIEW`. A reviewer who is also the applicant
  gets 404 `NOT_FOUND`, as for an id that does not exist and as reading
  it answers, before any other check, so nothing tells them what became
  of it. The refusal is kept as an audit row,
  `onboarding.application.decision_refused` with `KYC_OWN_APPLICATION`,
  never in the answer. The reviewer's roles are read again once the row
  is locked, so a role taken away while the request waited is seen, and
  the decision answers 403 `FORBIDDEN`.

## What the mock does

With `KYC_PROVIDER=mock`, the default, the provider's hosted check is a
page of this app with a sandbox panel. The visitor picks the outcome:
approve, ask for one more thing, send to a reviewer, decline with
another try, decline for good, or let it expire. The mock keeps the
pick and has the result ready `MOCK_SETTLE_SECONDS` later (20 by
default), so the waiting state is real. The pick also queues the
question about it in its own transaction, under the key the sweeper
would use for that attempt, and kicks background work, so the next run
asks at once and the page moves on from "finish the check". "Let it
expire" plays a check nobody finished: it keeps waiting for the person
and closes at that time, so the application goes from `hosted_check` to
`expired`. A
check nobody finishes closes after 30 minutes. See [docs/providers/kyc.md](../providers/kyc.md) for
the details.

## Try it

Sign in as Sam Patel (`sam.patel@example.org`), the persona who has not
been verified. The home page shows a card to finish setting up, and
each form that moves money says why it is closed, with a link to here. On
`/app/onboarding`, choose "For myself", answer the questions and send, open the check, pick
an outcome, and watch the page move on by itself. Pick "Send to a
reviewer" and then decide it as Riley Chen at `/ops/kyc`.

A verification Sam earns survives a re-seed, so on one database the
walk happens once. A fresh database (`docker compose down -v`, then
migrate and seed) starts it over.
