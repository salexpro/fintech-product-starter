# A second person's approval

Some ops actions send money out, or post it on a person's word. From an
amount you set, one person asks for such an action and another person
approves it. Until then nothing about the record changes.

It is off unless you set `SECOND_APPROVAL_FROM`. The decision is in
[ADR 0020](../adr/0020-a-second-persons-approval.md). Two actions are outside
the setting and always take two: letting a frozen account go on
([freezing an account](account-freeze.md)), and taking a customer's second
factor away ([recovery](../auth/recovery.md#when-everything-is-lost)).

## What needs two people

| Action                                                | A second person                 | Why                                                      |
| ----------------------------------------------------- | ------------------------------- | -------------------------------------------------------- |
| Release a hold                                        | From the amount                 | The money can then move                                  |
| Approve a Travel Rule record                          | From the amount                 | The send goes on to the custodian                        |
| End a parked transfer: mark settled, failed, returned | From the amount                 | It posts or gives back money on a person's word          |
| Carry on with any other parked transfer               | No                              | The same step runs again under the provider's own key    |
| Keep a late return settled                            | From the amount                 | The customer keeps money the bank took back              |
| Carry on after `CUSTOMER_NOT_PAYABLE`                 | From the amount                 | It pays someone the system had refused to pay            |
| Carry on with a payout of before a freeze             | From the amount                 | The freeze stops it, whatever else had parked it         |
| Give a role that can act (reviewer, admin)            | Always, while the setting is on | Otherwise one admin makes their own second person        |
| Put a customer on the level Raised                    | Always, while the setting is on | More can leave from then on, and no amount says how much |
| Let a frozen account go on                            | Always, also with it off        | Money can leave the account again                        |
| Take a second factor away                             | Always, also with it off        | A password alone gets in after it                        |
| Freeze an account                                     | No                              | It only stops money, and cannot wait                     |
| Reject a hold or a record, ask again about a record   | No                              | Nothing leaves the platform                              |
| Take a role away, or give Auditor                     | No                              | Taking away must work at once, and an auditor only reads |
| End an order at the broker, poll a conversion again   | No                              | The broker or the issuer decides how it ends             |
| Requeue an event, end a reconciliation break          | No                              | Neither decides about money that was not decided on      |

Carrying on needs somebody else where it decides about money that the
system refused to decide. The policy answers that for each reason a
transfer is parked (`CARRY_ON_DECIDES`), and a reason it does not know
counts as yes. For the others the provider is asked again under the same
key, or the same check runs again.

The reason is not all of it. A payout can wait because its bank was down,
and its account is frozen meanwhile. The freeze would stop it at its
hand-over, so carrying on is what lets it go out
([letting the account go on](account-freeze.md#letting-the-account-go-on)).
The policy asks that as well (`passesFreeze`).

The server decides, in `src/domain/approvals/policy.ts`. A test lists
every function that carries out one of these actions with the files that
may call it (`src/server/approvals/no-way-round.test.ts`).

## The setting

`SECOND_APPROVAL_FROM` is an amount in dollars, such as `1000` or
`250.50`. `0` is every amount, and unset is off. One ACUSD counts as one
dollar. Amounts are compared in minor units, and the amount itself needs
two people. It is an environment variable, so nobody who is signed in can
change it.

**Parts are added up.** What one person released or resolved alone for one
customer in the last 24 hours is added to the amount of the next action. So
a payment let through in parts takes two people where the whole of it
would. The page says so before anything is sent: "You released or resolved
$700.00 for this customer in the last 24 hours. With this it is $1,000.00,
and from $1,000.00 on it takes two people." The second person reads it too.
Money is added up, and not actions: a send that one person releases from
screening and then approves for the Travel Rule counts once.

It is read from the audit log, which nobody can change, behind the
customer's row: two releases at the same moment are added up one after the
other. What two people approved does not count again, and neither does a
rejection or carrying on where that decides nothing.

A change of the setting counts for the next action:

- **Turned off, or raised.** One person can act again. A request that
  waits can still be approved, and only by somebody else. If the record
  is acted on directly, the request lapses.
- **Turned on, or lowered.** The next release asks.

## A small team

- **One person.** Leave it off. With it on, requests wait and run out.
- **Turning it on.** Give the second person their role first. After that
  a role that can act needs two people as well.
- **One admin and one reviewer are enough.** A reviewer approves what an
  admin asked for, also a transfer or a role that a reviewer cannot ask
  for. The other way round works too.
- **Nobody left to approve.** The app never relaxes the rule. The page of
  the request says that nobody else can approve it. Whoever runs the
  deployment can unset the variable.

## Asking

The routes are the ones that act: release a hold, resolve a transfer,
approve a Travel Rule record, set roles. They run every check they
always run, the code of step-up included. Where a second person is needed
they then file a request and answer **202** instead of 200, with the
record as it still is. `approval.pending` names the request.

For one record, one request of a kind waits at a time. A second one is
409 `APPROVAL_PENDING`. Two kinds can wait side by side, such as raising a
customer's level and letting their frozen account go on.

**A page that asks never acts.** What one person let through is added up
over 24 hours, so an action that took two people when the page was read can
take one by the time it arrives. A page that says "Ask to release" sends
`onlyAsk`, and the route then files the request all the same. Without it,
the person would have released money they only meant to ask about.

A request keeps the version of the record the person looked at, the
checked body as codes, the amount, and whose money it is. It holds no
free text.

The reason is part of that body. A person who asks to release a hold says
why, from the list of releases, before their code. The page of the
request shows it as "Why" to the one who decides, and the approval writes
it on the hold, in its log and in the audit row, next to both names. The
one who approves gives no reason of their own.

## Approving

`POST /api/ops/v1/approvals/{approvalId}/approve` does what was asked, in
one transaction:

1. Lock the record, its customer and then the request. Every write takes
   them in [this order](../ledger.md#the-order-of-locks).
2. Check the person who approves. A request about their own money is 404.
3. The record has to be the one that was looked at: the same version, or
   for a role the same roles as before. For carrying on with a payout, the
   account was not frozen since either: both people decide after the last
   freeze.
4. Run the action's own checks again for the person who **asked**, with
   the roles they hold now.
5. Do it, through the same functions as an action one person takes, and
   close the request.

If any step fails, all of it is rolled back: the request still waits and
the code is not spent.

| Code                               | When                                                 | The API answers |
| ---------------------------------- | ---------------------------------------------------- | --------------- |
| `APPROVAL_CLOSED`                  | It has ended                                         | 409             |
| `APPROVAL_EXPIRED`                 | Its 72 hours are over                                | 409             |
| `APPROVAL_DECIDE_NOT_PERMITTED`    | The role cannot decide requests                      | 403 `FORBIDDEN` |
| `APPROVAL_OWN_REQUEST`             | The person asked for it                              | 403             |
| `APPROVAL_OWN_ACCOUNT`             | It is about the person's own roles                   | 403             |
| `APPROVAL_SUBJECT_CHANGED`         | The record changed, or a freeze came, see step 3     | 409             |
| `APPROVAL_REQUESTER_NOT_PERMITTED` | The person who asked no longer has the role          | 409             |
| `DEMO_OTHER_TOUR`                  | In demo mode, another visitor's tour made its record | 403             |

Both people enter a fresh code or use a passkey: the one who asks under
the scope of the action, the one who approves under
`ops:approval:decide`, once per approval. Turning step-up off
(`STEP_UP_ENFORCEMENT=off`) does not remove the second person.

**Two at once.** The locks put them one after the other. The second finds
a request that has ended, or a record that has changed, and does nothing.

## How a request ends

| State       | How                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `approved`  | Someone else approved it, and it was done in the same transaction                                                                                |
| `declined`  | Someone else said no. Nothing else changes                                                                                                       |
| `withdrawn` | The person who asked took it back                                                                                                                |
| `lapsed`    | 72 hours went by, the record changed first, such as a rejected hold, a freeze came (step 3), or somebody without their second factor got back in |

The sweeper `approvals.lapse` closes requests that can no longer be
approved. A request for a role ends at once, in the transaction of any
other change to that person's roles, so it is not good again when they
come back. It only tidies the queue: an approval checks the clock and the
record itself.

## Who did what

The person who approved is the actor of the action's audit row, and the
row names the person who asked (`requestedBy`) and the request
(`approvalId`). The record's timeline says "Asked for by Riley Chen,
approved by Morgan Diaz". The request has audit rows of its own for each
move.

## What the database holds to

Postgres refuses these whatever the app does (migration 0060):

- an approval by the person who asked, by the person it is about, or
  after its time;
- a request about the money of the person who asks;
- a second request of the same kind that waits for the same record;
- a request that starts as anything but pending, or that names the wrong
  user for its customer;
- a change to what was asked for, any change to a request that has ended,
  and a delete.

## What it leaves out

- **Parts over more than a day**, or between two people who each stay below
  the amount.
- **One person with two accounts** counts as two people.
- More than two people, and amounts by role.
- A message to the second person. The console's home counts what waits.
- Approval for API keys, webhook endpoints and the outbox switches.
- A way round for an emergency, other than the setting.
