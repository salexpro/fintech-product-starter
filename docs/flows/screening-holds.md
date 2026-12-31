# Screening holds

Every withdrawal is screened before it goes out. One that a check flags waits
for a reviewer, who releases or rejects it. That wait is a **hold**. Deposits,
orders and conversions are not screened.

The rules are in `src/domain/compliance`, the check and the holds in
`src/server/compliance`, and the vendor behind the check is the
[`screening` provider](../providers/screening.md).

## How a hold meets a withdrawal

Transfers and holds never import each other. They meet at one function,
`screen`, and at one outbox event that comes back.

```mermaid
sequenceDiagram
    actor Customer
    participant T as Transfers flow
    participant S as screen()
    participant P as Screening provider
    participant H as Holds
    actor Ops as Reviewer

    Customer->>T: Asks for a withdrawal
    T->>S: screen(tx, request) in the handler's transaction
    S->>S: Lock this subject, look for an earlier hold
    alt An earlier hold
        S-->>T: The open or rejected hold, or clear once released
    else First check of this subject
        S->>S: House rules, such as the review limit
        S->>P: Screen it, under the key of the subject, rule or not
        P-->>S: Clear, or review with a reason
        alt Neither a rule nor the provider flagged it
            S-->>T: clear
        else A rule or the provider flagged it
            S->>H: Opens one hold
            S-->>T: hold, with the hold's id and reason
            Ops->>H: Release or reject, with a note and the version they saw
            H->>T: One event, released or rejected
        end
    end
```

- **A subject is screened once.** After that its hold is the answer, and a
  release is clear without a second call to the provider.
- **The hold opens in the caller's transaction,** so a hold exists exactly when
  the parked withdrawal does.
- **The decision and its event commit together.** The event,
  `transfer.screening.decided`, is keyed `hold:<holdId>`, so there is one per
  hold. Build it with `screeningEvent` and read it with `screeningEventPayload`.
- **Holds never read the transfers table.** What ops needs is copied onto the
  hold when it opens, with the counterparty masked.

A flow of your own that should be screened calls `screen` in the transaction
that moves its record, and handles the event.

## The check

House rules add a reason to hold and never replace the provider, which is asked
either way. There is one rule, the review limit (`SCREENING_REVIEW_LIMITS` in
`src/domain/compliance/rules.ts`): more than 5,000.00, in USD or ACUSD. Keep it
below the cap of a single withdrawal, or it holds nothing.

| Code                             | Comes from      | What ops reads              |
| -------------------------------- | --------------- | --------------------------- |
| `SCREENING_AMOUNT_LIMIT`         | The house rule  | Over the review limit       |
| `SCREENING_COUNTERPARTY_WATCHED` | The provider    | Watched counterparty        |
| `SCREENING_PROVIDER_REVIEW`      | The provider    | Provider asked for a review |
| `SCREENING_CHECK_FAILED`         | A final failure | Screening could not finish  |

When both flag a movement, the hold carries the provider's reason, and both
findings are in its details.

### When the provider is down

**A withdrawal is never passed unscreened because the provider did not answer.**

- An outage, or no answer within five seconds
  (`SCREENING_PROVIDER_DEADLINE_MS`), is thrown on, and the outbox runs the
  event again. After the last attempt the event is dead and the withdrawal stays
  where it is, with its money locked
  ([the runbook](../runbooks/stuck-background-work.md)).
- A failure that will not change opens a hold with `SCREENING_CHECK_FAILED`, and
  a reviewer decides in place of the check.

The key is `screening:<type>:<id>` on every attempt, so a retry gets the first
answer and starts no second case at the vendor.

## Who can do what

Reviewers and admins see holds and decide them (`ops:holds:decide`). An auditor
only reads.

- Releasing lets money leave, so it takes a fresh step-up code for this hold,
  this version and this reason. Rejecting takes none.
- From `SECOND_APPROVAL_FROM` on, a release is maker-checker: it files a
  request, answers 202, and the hold stays open until someone else approves
  ([second approval](second-approval.md)).
- **Nobody sees or decides a hold about their own money.** For staff who are
  also customers, a hold on their own account answers 404 and is left out of the
  list, the auditor included. A decision sent by its id is 403
  `HOLD_OWN_CUSTOMER`.

### Why it was decided

The reason comes from a fixed list, one per decision, and never from free text,
because it is stored in logs that cannot be edited:

| Release                               | Reject                                 |
| ------------------------------------- | -------------------------------------- |
| False match                           | Suspected fraud                        |
| Known counterparty                    | The counterparty could not be verified |
| Checked with the customer             | The customer asked to cancel           |
| Fits what is known about the customer | Outside what the policy allows         |
| Checked by hand, without the provider |                                        |

### A match, false or true

On a watch list hit the page shows the two sides to compare: who is on the list
("On the list as"), and whose wallet it is, as the customer said when they added
the address ("Declared as"). The request for a second person shows the same, so
whoever approves does not have to take the first one's word.

Do not reject a true match. A rejection gives the money back, and for a blocked person US
rules can ask for the opposite: hold the money and report it within 10 business
days ([OFAC FAQ 36](https://ofac.treasury.gov/faqs/36),
[646](https://ofac.treasury.gov/faqs/646)). The page says so above the buttons.
Leave the hold open, which keeps the money locked, freeze the account, and file
the report outside the app. Nothing here files it or marks the hold as a match, so
it stays in the queue.

### Two reviewers at once

A decision names the version it was made on. The first one to get the row lock
decides. The other gets 409 `STALE_RECORD`, and the screen loads the hold again
and says what became of it. If it sent the new version, it gets 409
`HOLD_DECIDED`. Either way there is one decision and one event.

`holdActionGate` (`src/domain/compliance/gate.ts`) is asked by the server before
a decision and by the screen, so a disabled button gives the reason the server
would.

## What the customer sees

**A customer is never told why something is held:** not the reason, not the
provider, not who decided. Naming a rule or a list tells someone who is being
looked at what to change next time.

A held withdrawal reads "In review" with one sentence, the same for every reason
(`IN_REVIEW_COPY` in `src/domain/transfers/display.ts`). A test fails if it
names a cause. A flow that wants words of its own uses `holdCustomerCopy`, which
is held to the same rule. Nothing of the hold is in the customer's timeline.
