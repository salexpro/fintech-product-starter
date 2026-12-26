# Screening holds

A movement of money is screened before it goes ahead. Most are clear.
One that a check flags waits for a person in ops, who releases it or
rejects it. That wait is a **hold**.

This page is the flow from the check to the decision, who may do
what, and what the customer is told. The provider behind the check is
in [providers/screening.md](../providers/screening.md).

- The rules, as pure functions: `src/domain/compliance`
- The check, the holds and what the API does with them:
  `src/server/compliance`
- The table: `screening_holds`, in `src/server/db/schema/compliance.ts`
- The routes: `src/app/api/ops/v1/holds`
- The screens: `/ops/holds` and `/ops/holds/[holdId]`

## How a hold meets a withdrawal

The transfers flow and the holds module are built apart and never
import each other. They meet at one function, `screen`, and at one
outbox event that comes back.

```mermaid
sequenceDiagram
    actor Customer
    participant T as Transfers flow
    participant S as screen()
    participant P as Screening provider
    participant DB as Postgres
    participant H as Hold routes
    actor Ops as Person in ops

    Customer->>T: Asks for a withdrawal
    T->>DB: Saves it, appends its event, locks the money
    Note over T,DB: The outbox runs the event's handler
    T->>S: screen(tx, request) in the handler's transaction
    S->>DB: Lock this subject, look for an earlier hold
    alt An earlier hold
        S-->>T: The open or rejected hold, or clear once released
        Note over S,P: Not sent to the provider again
    else First check of this subject
        S->>S: House rules, such as the review limit
        S->>P: Screen it, under the key of the subject, rule or not
        P-->>S: Clear, or review with a reason
        Note over S,P: Down or silent for 5 s, it throws and the outbox retries
        alt Neither a rule nor the provider flagged it
            S-->>T: clear
            T->>T: Goes on to the payout, or to the Travel Rule
        else A rule or the provider flagged it
            S->>DB: Opens one hold, its first move, an audit row
            Note over S,DB: The provider's reason first, both findings in details
            S-->>T: hold, with the hold's id and reason
            T->>T: Parks the withdrawal under the hold
            Customer->>T: Sees "In review"
            Ops->>H: Release or Reject, with why and the version they saw
            H->>DB: Lock, check the version, ask the gate
            H->>DB: Decide, record the move, audit row at high severity
            H->>DB: Append the screening event on the transfer
            Note over T,DB: The outbox runs the transfers handler
            alt Released
                T->>T: Goes on to the payout, or to the Travel Rule
            else Rejected
                T->>T: Gives the locked money back
            end
        end
    end
```

What to notice:

- **An earlier hold answers first.** A subject is screened once. After
  that, its hold is the answer, and a release is clear without a
  second call to the provider. Every other movement goes to the
  provider, whatever the house rules found.
- **The hold opens in the caller's transaction.** If the handler that
  called `screen` fails later, the hold rolls back with it, and the
  retry screens again. A hold exists exactly when the parked withdrawal
  does.
- **The decision and its event commit together.** The event is
  appended in the transaction that decides the hold, on the transfer's
  own aggregate, with the key `hold:<holdId>`. The transfers flow
  handles it in order with the transfer's other events.
- **The holds module never reads the transfers table.** What ops needs
  to see is copied onto the hold when it opens: the direction, the
  asset, the amount, the kind of the other side and a masked
  reference.

### The event

Build it with `screeningEvent({ subject, holdId, resolution })` from
`src/domain/compliance/screening.ts`, and read it with
`screeningEventPayload`. Neither side writes the type or the payload
by hand.

A release and a rejection are one event type,
`transfer.screening.decided`, with `{ holdId, resolution }` in the
payload, and the resolution is `released` or `rejected`. With one type
and the key `hold:<holdId>`, the outbox keeps one event per hold. When
`append` answers `appended: false`, the hold was decided already: the
decision throws, its transaction rolls back, and the route answers 409
`HOLD_DECIDED`.

## The hold

```mermaid
stateDiagram-v2
    [*] --> open: a check flags the movement
    open --> released: a person releases it, with a note
    open --> rejected: a person rejects it, with a note
    released --> [*]
    rejected --> [*]
```

- The machine is `holdMachine` in `src/domain/compliance/holds.ts`,
  and every move goes through `recordTransition`.
- A hold is decided once. `released` and `rejected` have no way out.
- At most one hold of a subject is open, by a partial unique index. A
  subject can have another hold later only after its earlier one was
  decided.
- The row carries `version`. Every change adds one, and a decision has
  to name the version it was made on.

## The check

`screen(tx, request, context)` runs the check of the holds module, in
this order:

1. **One check per subject at a time.** A transaction-scoped lock on
   the subject. A second call for the same transfer waits, then finds
   what the first one did.
2. **An earlier hold is the answer.** An open hold is returned as it
   is. A rejected one too: the movement was refused, and the event
   that says so is already on its way. A released one is clear. So
   calling again never opens a second hold, and a subject whose hold
   was released is clear on the next call.
3. **House rules.** A movement over the review limit of its asset is
   held, whatever the provider says. A rule adds a reason to hold and
   never takes the place of screening: the provider is asked next all
   the same. The limits are `SCREENING_REVIEW_LIMITS` in
   `src/domain/compliance/rules.ts`:

   | Asset | Review limit | Held from        |
   | ----- | ------------ | ---------------- |
   | USD   | 10,000.00    | 10,000.01        |
   | ACUSD | 10,000.00    | 10,000.000001    |
   | Share | None         | Never, by amount |

4. **The provider**, for every movement. Clear, or a review with a
   reason and the provider's reference. The mock answers review for an
   amount that ends in 66 and for a few made-up watched counterparties
   (see [providers/screening.md](../providers/screening.md)).

When a rule or the provider flags the movement, **one hold** opens:

- **Its reason is the provider's** when the provider flagged it, or
  could not check it, because that is what a reviewer must read first.
  Otherwise it is the rule's.
- **Its details keep both findings**: the rule's facts, such as
  `{ "rule": "review_limit", "limit": "10000.00" }`, and what the
  provider said under `provider`, which is `{ "outcome": "clear" }`
  when it found nothing. The ops screen reads them through an allow
  list of codes and plain facts (`holdDetailsForOps` in
  `src/domain/compliance/hold-details.ts`): the provider's own words
  and the text of a failed call stay in the database and the log.
- **Its provider reference** is the provider's id for the check. It is
  empty only when the provider could not check the movement.

So a withdrawal of 20,000.00 to a watched account is held as a watched
counterparty, with the review limit in its details. A release then
lets it go on a hold that was screened, and the next call is clear
without a second call to the provider.

### When the provider is down

**A withdrawal is never passed unscreened because the provider could
not answer.**

- A failure that may pass (an outage, a timeout, anything the app does
  not recognise) is thrown on, whether or not a house rule applies. A
  movement over the review limit is not held for the limit alone while
  the provider is down: it waits for the provider like any other. The
  caller's transaction rolls back, and the outbox runs its event again
  later, with a growing wait. After the last attempt the event is dead
  and the transfer stays where it was, visible to an operator. See
  [the runbook](../runbooks/stuck-background-work.md).
- A provider that does not answer within five seconds
  (`SCREENING_PROVIDER_DEADLINE_MS`) has timed out, which is the first
  kind of failure. The call runs in the caller's transaction with the
  subject locked, so the deadline keeps a hung provider from holding
  them open.
- A failure that will not change (the provider says it will never
  screen this request) opens a hold with the reason
  `SCREENING_CHECK_FAILED`, also over the review limit. A person
  decides in place of the check.

The provider is called under the key `screening:<type>:<id>`, made by
`providerKey` from the step and the subject and never from the event.
It is the same on every attempt, so a retry after a crash or a
timeout, or a requeued event, gets the first answer and starts no
second case on the provider's side.

### The reasons

| Code                             | Comes from      | What ops reads              |
| -------------------------------- | --------------- | --------------------------- |
| `SCREENING_AMOUNT_LIMIT`         | A house rule    | Over the review limit       |
| `SCREENING_COUNTERPARTY_WATCHED` | The provider    | Watched counterparty        |
| `SCREENING_PROVIDER_REVIEW`      | The provider    | Provider asked for a review |
| `SCREENING_CHECK_FAILED`         | A final failure | Screening could not finish  |

`HOLD_OPS_COPY` in `src/domain/compliance/hold-copy.ts` has the plain
meaning of each, which the detail screen shows. A test fails for a
reason without an entry.

## Who can do what

| Role         | See holds | Release | Reject |
| ------------ | --------- | ------- | ------ |
| Ops reviewer | Yes       | Yes     | Yes    |
| Ops admin    | Yes       | Yes     | Yes    |
| Auditor      | Yes       | No      | No     |
| Customer     | No        | No      | No     |

- Seeing is `ops:holds:read`. Deciding is `ops:holds:decide`.
- Both ask why, in a dialog that shows the amount, the customer and
  where the money goes. Letting money go asks as much as refusing it.
- Releasing lets money leave, so it also needs a fresh authenticator
  code, the step-up scope `ops:hold:release`. The dialog that asks for
  the code shows the same facts and the reason. The code is good for
  that release and no other: this hold, this version, this reason, for
  five minutes.
- **Nobody sees a hold about their own money in ops.** For a member of
  staff who is also a customer, a hold on their own account is a hold
  that does not exist: `GET /api/ops/v1/holds/{holdId}` answers 404,
  as for an id that names no hold, and the list leaves it out. Not its
  reason, its meaning, what the provider found or its reference. The
  same for every role, the auditor included. Someone else in ops reads
  it and decides it.
- **Nobody decides a hold about their own money.** Should such a
  person send a release or a rejection by its id all the same, it is
  refused with 403 `HOLD_OWN_CUSTOMER`, whatever their role.

### Why it was decided

The reason is a note from a fixed list, one list for each decision
(`HOLD_RELEASE_NOTES` and `HOLD_REJECT_NOTES`). It is never free text: it
is stored in logs that cannot be edited.

| Release                               | Reject                                 |
| ------------------------------------- | -------------------------------------- |
| False match                           | The check was right: a confirmed match |
| Known counterparty                    | Suspected fraud                        |
| Checked with the customer             | The counterparty could not be verified |
| Fits what is known about the customer | The customer asked to cancel           |
| Checked by hand, without the provider | Outside what the policy allows         |

The note is on the hold, it is the reason of the move in the transitions
log, and it is in the audit row. The page of the hold shows it under
Decision and in the timeline. A check on the table refuses a note from
the other list. A release from before this was asked for has none.

### The action gate

One pure function, `holdActionGate` in
`src/domain/compliance/gate.ts`, answers for each action whether it is
open and, if not, a code and a sentence. The server asks it before a
decision, and the detail screen shows its answer, so a button is
disabled with the same reason the server would give.

| Code                        | When                                                   | The API answers |
| --------------------------- | ------------------------------------------------------ | --------------- |
| `HOLD_DECIDED`              | The hold was released or rejected                      | 409             |
| `HOLD_DECIDE_NOT_PERMITTED` | The role cannot decide holds                           | 403 `FORBIDDEN` |
| `HOLD_OWN_CUSTOMER`         | The hold is about the person's own money               | 403             |
| `DEMO_OTHER_TOUR`           | In demo mode, another visitor's tour made its transfer | 403             |

### A decision, step by step

`POST /api/ops/v1/holds/{holdId}/release` and `.../reject` carry an
`Idempotency-Key`, the `expectedVersion` the person looked at and a
`note`.

1. The permission, the rate limit and the request, as on every route. No
   note, or one from the other list, is 422.
2. A finished request with the same key gets its stored answer, and
   nothing else happens: a replay appends no second event.
3. Release only: the step-up grant, for this very request.
4. The row is locked.
5. An old version is 409 `STALE_RECORD`. The screen loads the hold
   again. When the fresh copy is still open, it says the hold changed
   while the person was looking, to check it and decide again. When it
   was released or rejected meanwhile, it says so, and that nothing is
   left to decide.
6. The gate. A hold that was decided is 409 `HOLD_DECIDED`, and the
   screen shows that reason and does not send again.
7. A release from the amount of `SECOND_APPROVAL_FROM` on stops here: it
   is filed as a request with its note, the answer is 202 and the hold
   stays open until someone else approves ([second-approval.md](second-approval.md)). A
   rejection never needs that.
8. The state, the move and an audit row at high severity, each with the
   note, and the screening event without it, in one transaction. Then the background work is
   started, so the transfer moves on without waiting for the next
   tick.

Two people deciding one hold at the same moment: one gets the lock
first and decides. The other then finds a newer version and gets
`STALE_RECORD`, or `HOLD_DECIDED` if it sent the newer version. One
decision, one event.

## What the customer sees

**A customer is never told why something is held.** Not the reason,
not the provider, not who decided. Naming a rule or a list would tell
someone who is being looked at what to change next time.

The transfers screen shows `IN_REVIEW_COPY` from
`src/domain/transfers/display.ts` under a held withdrawal, for every
reason:

> We are looking at this transfer. You do not need to do anything now.
> We will contact you if we need something from you.

A test in `display.test.ts` fails if the text names a cause. A flow that
wants a text of its own can use `holdCustomerCopy(reason)` in
`src/domain/compliance/hold-copy.ts`. It answers with the same words
for every reason, and for a reason it does not know, and a test fails
if one reason's text differs or hints at a cause. No screen uses it
yet.

What stays in ops: the reason code and its meaning, the provider's
reference and details, the masked counterparty, who decided and the
note. The transitions log holds some of this, and a customer timeline
built with `toTimeline` shows none of it unless a flow puts it into
words on purpose.
