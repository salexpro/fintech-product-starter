# The ops console

`/ops` is where staff work the review queues, unstick money and answer a
customer on the phone. It has no back door: screens read through the same API as
the rest of the product, and every button calls a route that checks the rules
again.

## Who can do what

The matrix is data, in `src/domain/authz/permissions.ts`. Tests compare it
with this table.

| Permission                 | Customer | Reviewer | Admin | Auditor | Why                                                       |
| -------------------------- | -------- | -------- | ----- | ------- | --------------------------------------------------------- |
| `ops:console:access`       | No       | Yes      | Yes   | Yes     | Staff only, no customers                                  |
| `ops:users:read`           | No       | Yes      | Yes   | Yes     | Everyone may know who holds which role                    |
| `ops:roles:assign`         | No       | No       | Yes   | No      | Grants every other permission                             |
| `ops:customers:read`       | No       | Yes      | Yes   | Yes     | Support starts here                                       |
| `ops:customers:freeze`     | No       | Yes      | Yes   | No      | Only stops money, and cannot wait for an admin            |
| `ops:customers:unfreeze`   | No       | No       | Yes   | No      | A request. Someone else approves it                       |
| `ops:second-factor:remove` | No       | No       | Yes   | No      | A request too: afterwards a password is enough to sign in |
| `ops:kyc:read`             | No       | Yes      | Yes   | Yes     | A reviewer's queue                                        |
| `ops:kyc:decide`           | No       | Yes      | Yes   | No      | Daily review work                                         |
| `ops:kyb:read`             | No       | Yes      | Yes   | Yes     | A reviewer's queue                                        |
| `ops:kyb:decide`           | No       | Yes      | Yes   | No      | Daily review work                                         |
| `ops:holds:read`           | No       | Yes      | Yes   | Yes     | A reviewer's queue                                        |
| `ops:holds:decide`         | No       | Yes      | Yes   | No      | Daily review work                                         |
| `ops:travel-rule:read`     | No       | Yes      | Yes   | Yes     | The queue, without the names                              |
| `ops:travel-rule:decide`   | No       | Yes      | Yes   | No      | Also opens the names in the record                        |
| `ops:transfers:read`       | No       | Yes      | Yes   | Yes     | You cannot decide a hold without the transfer             |
| `ops:transfers:resolve`    | No       | No       | Yes   | No      | Moves or returns money outside the flow                   |
| `ops:orders:read`          | No       | Yes      | Yes   | Yes     | Orders, fills and conversions explain a balance           |
| `ops:orders:resolve`       | No       | No       | Yes   | No      | Ends an order at the broker and releases its lock         |
| `ops:recon:read`           | No       | Yes      | Yes   | Yes     | Explains a parked or missing movement                     |
| `ops:recon:resolve`        | No       | No       | Yes   | No      | Closes a difference with the bank for good                |
| `ops:approvals:read`       | No       | Yes      | Yes   | Yes     | The maker-checker queue                                   |
| `ops:approvals:decide`     | No       | Yes      | Yes   | No      | One admin and one reviewer make two people                |
| `ops:limits:read`          | No       | Yes      | Yes   | Yes     | Explains a refused payment                                |
| `ops:limits:change`        | No       | No       | Yes   | No      | Lets more money leave from then on                        |
| `ops:outbox:read`          | No       | Yes      | Yes   | Yes     | A stuck record is often a dead event                      |
| `ops:outbox:manage`        | No       | No       | Yes   | No      | Requeues events and stops background work for everyone    |
| `ops:ledger:read`          | No       | Yes      | Yes   | Yes     | The journals settle an argument about money               |
| `ops:audit:read`           | No       | No       | Yes   | Yes     | Shows what every colleague did, reviewers included        |
| `ops:alerts:read`          | No       | Yes      | Yes   | Yes     | All staff see what is broken and who has it               |
| `ops:alerts:take`          | No       | Yes      | Yes   | No      | Says who is on it, ends nothing                           |
| `ops:integrations:read`    | No       | No       | Yes   | Yes     | Keys and webhooks are no part of a review                 |
| `ops:integrations:manage`  | No       | No       | Yes   | No      | A key reads every transfer                                |

An auditor reads everything and writes nothing. An admin has all a reviewer
has.

Actions that release money or give access also ask for a fresh second factor
([which ones](step-up.md#scopes)). Large releases, unfreezing an account and
removing a second factor need maker-checker
([second approval](flows/second-approval.md)). Staff who recovered their own
account can only look and freeze for the next `RECOVERY_HOLD_HOURS`. Everything
else answers `RECOVERY_HOLD`.

Every route, with its parameters and errors, is in the
[OpenAPI document](../openapi/openapi.json) under `/api/ops/v1`.

## Gates and actions

A permission says who may try. A **gate** says whether you may do it to this
record now. It is a pure function from the record, the caller and their
permissions to an answer for each action: allowed, or a stable code and one
sentence.

The route asks the gate again under the row lock. The API sends the same
answers as `actions` on the record, so the screen can disable a button and say
why instead of failing after the click.

Build one from the helpers in `src/domain/ops/gate.ts`. Rules run in order and
the first refusal wins. The worked example is the gate of a hold,
[`src/domain/compliance/gate.ts`](../src/domain/compliance/gate.ts), with its
buttons in
[`HoldActions.tsx`](../src/components/ops/holds/HoldActions.tsx).

Three rules hold for every action on a record:

- It carries `expectedVersion` and an idempotency key. An old version is 409
  `STALE_RECORD`: the screen reloads and you decide again.
- A reason, where one is asked for, comes from a fixed list and not a text box.
  Free text in an audit log that nobody can edit is where personal data goes to
  stay.
- Success shows once the server has answered, never before.

## What every screen shares

**Staff never see their own records.** Someone on staff may be a customer too.
Lists, counts and the audit log leave their records out, and a page or an action
answers 404 before any gate speaks. The SQL conditions are in
[`own-records.ts`](../src/server/ops/own-records.ts). A new list that forgets
them lets staff watch their own hold being discussed. Totals that must stay
whole still [give a little away](security.md#information-disclosure).

**Lists** keep the view, filters and page in the URL. Names, emails and anything
else personal stay out of it. Queues run longest wait first, everything else
newest first.

**Names.** A list shows a customer's name only where the same permission opens
the record that names them. The Travel Rule queue is stricter: names go only to
roles that decide.

**Detail pages** (`src/components/ops/record`) read top down: what it is, how
much, whose, what you can do, then the history. Postings, outbox events and the
audit trail each appear only for a role that reads that area. Provider errors
are shown as a sentence and a code. The raw answer never reaches the screen.

## Adding a screen

1. **Permission.** Reuse one if you can. A new one goes in `permissions.ts`, its
   test and the table above.
2. **Route.** Lists take `cursor` and `limit`, in an order the server picks. A
   record with actions carries `version` and `actions`. Apply the own-records
   condition to the list, its counts and the page. The rest is in
   [adding a route](api.md#adding-a-route).
3. **Route tests.** Add a sample to `src/app/api/api.integration.test.ts`. It
   calls every route as every role.
4. **List.** `ListPage`, `Toolbar` and the cells in `list-parts.tsx`
   (`src/components/ops`) around a `RecordTable` (`src/components/data`), with
   filters through `useUrlState` (`src/lib/url-state.ts`). Make a yes or no
   filter a string enum: booleans do not survive a URL.
5. **Page.** `RecordPage`, with the gate's buttons in an `ActionsSection`. Pass
   its heading as `focusOnClose`, or keyboard focus is lost when a decision
   removes the button that had it.
6. **First paint.** Add the page under `src/app/(ops)/ops` and its link to
   `ops-nav.ts`. Hand its first queries to `ListPage` or `OpsData` as `seeds`,
   so it arrives with data
   ([ADR 0028](adr/0028-a-page-brings-its-data.md)). `first-paint.test.tsx`
   fails when a page asks for something it did not bring. Leave slow routes, and
   routes that log who looked, to the browser.

Copy `src/components/ops/holds` for the whole shape.

## Home

**The figures** cover today in UTC, next to the same time yesterday, with 28
days of bars. A transfer counts on the day it settled. If the bank takes it back
later, it counts the other way on that later day, so a closed day never changes.
One ACUSD is one dollar. Open breaks add up by size, so a missing 100 and a
surplus 100 make 200 and not zero. The list of breaks says that figure and the
one with signs next to it, because the days show the one with signs.

### Needs attention

One line for each queue with something in it, and one for each open
[alert](alerts.md). Every line is counted with the condition of the list behind
it, all in one snapshot, so the number you see is the number you get.

- **Now:** an alert that means money has stopped, or a ledger whose two
  databases differ.
- **Urgent:** dead events, stuck records, bank statements that stopped coming,
  and queues past their limit: an hour for a parked transfer, a day for a hold,
  a Travel Rule review, an approval or a break. Alerts go by the same limits.
- **No mark:** within its time. Identity and business reviews never get one,
  since no money waits in them.

"Stuck transfers" takes the place of "Parked transfers" once some are stuck for
another reason, such as a dead event. It has no age, because nothing records
when those got stuck.

## Identity reviews

`/ops/kyc` has the applications the provider could not decide, and everyone who is
politically exposed ([the flow](flows/onboarding.md)). The page shows the answers, the provider's
findings and every move. The provider's raw response is not there, and the API
does not carry it either.

A rejection takes a reason, which also decides whether the customer may apply
again. Neither decision asks for a code. They move no money, and the withdrawals
an approval opens up have their own checks.

## Business reviews

`/ops/kyb` gets every business application, clear or not
([the flow](flows/business-onboarding.md)). A failed check cannot be approved
(`KYB_CHECK_FAILED`). Approving something that was referred or flagged needs a
reason, or it is 422 `KYB_APPROVAL_REASON_REQUIRED`.

## Holds

`/ops/holds` has the withdrawals screening stopped. Releasing one asks for a
code, rejecting it does not, and each has its own list of reasons. Gate, order
of locks and wording are in [screening holds](flows/screening-holds.md).

## Travel Rule reviews

`/ops/travel-rule` has the sends no rule could settle
([the flow](flows/travel-rule.md)). Three things surprise people:

- Approve can be closed even though the record is in review. The approval note
  has to be true, and none is when the customer has no name on file or the
  vendor has said nothing about the address. Ask again or reject.
- A decision answers without the names. The page loads the record again to show
  them, because the stored idempotent response must not hold them.
- A send from before a freeze lands here too, even after the account is
  unfrozen.

The gate is `travelRuleActionGate` in `src/domain/travel-rule/ops-gate.ts`. A
decision locks the send first and the record second, like background work.

## Approvals

`/ops/approvals` is the maker-checker queue: who asked, for what, and what
approving will do. The maker can withdraw but not approve. What needs two people
is in [second approval](flows/second-approval.md).

## Transfers

`/ops/transfers` opens on **Parked**: transfers background work gave up on, the
one parked longest on top. **Stuck** adds those behind a dead event and those
whose provider answer cannot be read. **All** has the rest. Search takes our id
or the provider's reference.

The page shows why it was parked and from which state, the provider's reference
and the idempotency key we use there, the hold, the Travel Rule record, the
postings and the events.

### Resolving a parked transfer

Which way out to choose is in
[the runbook](runbooks/stuck-background-work.md#a-parked-transfer). These are
the rules the server holds you to
([`ops-gate.ts`](../src/domain/transfers/ops-gate.ts)):

- **The exits depend on where it was parked** (`parkedExits`). Anything else is
  `TRANSFER_EXIT_NOT_ALLOWED`.
- **A payout that never reached the provider cannot be marked settled**
  (`TRANSFER_NOT_HANDED_OVER`). That would book money that never went out.
- **If the provider may have the payout, failing it takes the note "Confirmed
  with the provider"** (`TRANSFER_PROVIDER_NOT_CONFIRMED`). Failing gives the
  customer the money back. If the bank paid as well, you have paid twice.
- **A deposit the customer has already spent cannot be marked returned.** The
  ledger refuses with `INSUFFICIENT_FUNDS`.
- **From `SECOND_APPROVAL_FROM` up, every end needs a second person.** Carrying
  on needs one only when it overrules the system: a late return, a customer who
  could not be paid, or an account frozen since the payout was requested.
- **`LEDGER_AHEAD`**, with TigerBeetle only: an earlier decision reached the
  ledger and was lost before Postgres saved it. The message names the button
  that repeats it. Press that one. Nothing moves twice
  ([why](ledger-tigerbeetle.md#turns)).

Before a payout goes back to the provider the page says whether the customer can
be paid now, and whether the account was frozen since. Read it: Carry on is how
a payout gets past a freeze.

## Customers

`/ops/customers` finds a customer by full email address, start of a name, or id.
The search is a `POST`, so what you type lands in no access log.

The page is built for having the customer on the phone: status and what they may
do now, balances, everything under way with what a freeze would do to each item,
limits, and how they sign in. Look at the saved addresses and their dates. An
address added last night is what an intruder leaves behind. Opening the page
writes an audit row, once an hour for each member of staff.

Freezing takes one person, unfreezing takes two
([how a freeze works](flows/account-freeze.md),
[what to do when an account was taken over](runbooks/account-takeover.md)).

The Limits card changes a customer's level. The rules are in
[what may leave](limits.md#changing-a-level).

## Reconciliation

`/ops/reconciliation` compares the ledger with the bank's statements: **Days**
with the proof of each, **Breaks** with what to do about each. An admin ends a
break with a reason. That posts nothing, which is why one code covers a batch of
them for ten minutes. [How it works](reconciliation.md),
[when it does not](runbooks/reconciliation.md).

## Orders

`/ops/orders` opens on **Stuck**: orders the broker still holds two days after
they were placed (`ORDER_POLLING_MAX_AGE_MS`), and expired ones a dead event
holds back.

**Cancel at the broker** ends one. The gate refuses it while the sweeper is
still polling (`ORDER_STILL_POLLED`) and for an order the broker never got
(`ORDER_NOT_AT_BROKER`: requeue its first event instead).

The call goes out inside the request and not through the outbox, because a dead
event would hold back anything queued behind it. It uses the key every cancel of
that order uses, so a second press cancels nothing twice. Fills that came first
stand, and the rest of the lock goes back to the customer.

- `ORDER_BROKER_UNAVAILABLE` (503): no answer. Press again.
- `ORDER_BROKER_REFUSED` (502): a final no. Requeue the dead event if there is
  one, otherwise it needs an engineer. The log has the broker's answer.
- Still open afterwards: the broker has not acted yet. Come back later.

## Conversions

`/ops/conversions` works the same way. Stuck means polled for a day without an
end (`CONVERSION_POLLING_MAX_AGE_MS`), or behind a dead event.

**Ask the issuer again** restarts polling for another day. It moves no money, so
it asks for a reason and no code. A dead event has to be requeued first
(`CONVERSION_HELD_BACK`), since the new poll would wait behind it for ever.

## Alerts

`/ops/alerts` shows what is broken now, what is watched and what was broken
before. **I'm on it** tells the others who has it. It neither hides nor ends the
alert, and nobody can close one by hand ([alerts](alerts.md)). Opening the page
also starts a look when one is due.

## Outbox

`/ops/outbox` is the state of background work: counts, the oldest wait, the
switches, and the events with dead ones first. Admins requeue dead events and
flip the switches. When to do either is in
[the runbook](runbooks/stuck-background-work.md).

- A requeue without a fix burns another hour or two of retries and dies again.
- An event whose type has no handler in this release cannot be requeued
  (`OUTBOX_EVENT_NOT_HANDLED`). No worker would ever claim it.
- `outbox_events` has no `row_version`, since the drain updates it all the time.
  The API works a version out of the attempts, the status and the count of
  requeues ([`ops-events.ts`](../src/server/outbox/ops-events.ts)), so a stale
  copy is refused even when the event died again looking exactly the same.
- While the emergency stop is on, every page of the console shows a banner.

## Ledger

`/ops/ledger` answers whether the ledger balances, and shows any journal. The
check reads every entry there is, so it runs when you open the page or press
Check again, and not on a timer. It lists at most 100 journals and 100 balances:
read a full list as "at least".

With TigerBeetle it also lists the journals the two databases disagree on, and
what to do about each ([runbook](runbooks/tigerbeetle.md)).

## Audit log

`/ops/audit` has every change, newest first, filtered by actor, action, record,
severity and time. Only an allow list of fields is shown (`auditChanges`), so an
error text or a provider's answer that slipped into a row stays off the screen.

## Users

`/ops/users` lists everyone who can sign in. With `SECOND_APPROVAL_FROM` set,
giving someone a role that can act goes to approval. Otherwise one admin could
create their own second person. Taking the customer role away blocks the
customer's access. Their money stays where it is.

## Integrations

`/ops/integrations` manages API keys and webhook endpoints
([what they do](integrations.md)). Reviewers do not see the area.

- A secret is shown once. Leave the page before you copied it and you rotate
  again: it is in no storage, and a replayed request gets null.
- Auditors see `/…` instead of the path of a webhook URL, which may hold a
  token.
- The two lists show the newest 25 each, with no pager. Older ones are reachable
  from their rows in the audit log.
- Ten endpoints can be active at once (`WEBHOOK_ENDPOINT_LIMIT`).
- **Send again** works on delivered webhooks too, with the same `webhook-id`. A
  receiver that does not deduplicate will book it twice.
