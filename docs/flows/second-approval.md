# A second person's approval

Maker-checker for ops: from an amount you set, one member of staff asks for an
action that sends money out or posts it on their word, and another approves it.
Until then nothing about the record changes. The reasons are in
[ADR 0020](../adr/0020-a-second-persons-approval.md).

## What needs two people

| Action                                                | A second person                 | Why                                                      |
| ----------------------------------------------------- | ------------------------------- | -------------------------------------------------------- |
| Release a hold                                        | From the amount                 | The money can then move                                  |
| Approve a Travel Rule record                          | From the amount                 | The send goes on to the custodian                        |
| End a parked transfer: mark settled, failed, returned | From the amount                 | It posts or gives back money on one word                 |
| Keep a late return settled                            | From the amount                 | The customer keeps money the bank took back              |
| Carry on after `CUSTOMER_NOT_PAYABLE`                 | From the amount                 | It pays someone the system had refused to pay            |
| Carry on with a payout from before a freeze           | From the amount                 | The freeze stops it, whatever else had parked it         |
| Give a role that can act (reviewer, admin)            | Always, while the setting is on | Otherwise one admin makes their own second person        |
| Put a customer on the level Raised                    | Always, while the setting is on | More can leave from then on, and no amount says how much |
| Unfreeze an account                                   | Always, also with it off        | Money can leave the account again                        |
| Take a second factor away                             | Always, also with it off        | A password alone gets in after it                        |

One person is enough for everything that only stops money or asks a provider
again: freezing, rejecting, carrying on with any other parked transfer, ending
an order at the broker, requeueing an event, taking a role away.

The policy is in `src/domain/approvals/policy.ts`. A park reason it does not
know counts as needing two.

## The setting

`SECOND_APPROVAL_FROM` is an amount in dollars, such as `1000`. `0` is every
amount, and unset is off. One ACUSD counts as a dollar. It is an environment
variable, so nobody who is signed in can change it.

**Parts are added up.** What one person released or resolved alone for one
customer in the last 24 hours counts toward the next action, so a payment cannot
be let through in slices. It is read from the audit log, behind the customer's
row, so two releases at once are added one after the other. A send that one
person releases from screening and then approves for the Travel Rule counts
once.

A change of the setting counts for the next action. A request that already waits
can still be approved, only by someone else.

- **One person on the team:** leave it off. With it on, requests wait and run
  out.
- **Turning it on:** give the second person their role first. After that a role
  needs two people as well.
- **One admin and one reviewer are enough.** A reviewer approves what an admin
  asked for, also what a reviewer cannot ask for.
- **Nobody left to approve:** the app never relaxes the rule. Whoever runs the
  deployment can unset the variable.

## Asking

The routes are the ones that act, with every check they always run, step-up
included. Where a second person is needed they file a request and answer **202**
with the record as it still is, and `approval.pending` names the request. A
second request of the same kind for the record is 409 `APPROVAL_PENDING`.

**A page that asks never acts.** Amounts add up over 24 hours and fall out
again, so an action that took two people when the page was read can take one by
the time it arrives. A page that says "Ask to release" sends `onlyAsk`, and the
route files the request all the same.

A request keeps the version of the record, the checked body as codes, with the
reason in it, and the amount.

## Approving

`POST /api/ops/v1/approvals/{approvalId}/approve` does what was asked, in one
transaction:

1. Lock the record, its customer and the request
   ([the order of locks](../ledger.md#the-order-of-locks)).
2. Check who approves: not the person who asked, and not about their own money
   or roles.
3. Check that the record is the one that was looked at, by its version, and that
   no freeze came since.
4. Run the action's own checks again for the person who **asked**, with the
   roles they hold now.
5. Do it, through the same functions as an action one person takes.

If any step fails, the request still waits and the code is not spent. Both
people give a fresh code or use a passkey. `STEP_UP_ENFORCEMENT=off` does not
remove the second person.

The code of a refusal says which check failed (`src/domain/approvals/gate.ts`):
`APPROVAL_SUBJECT_CHANGED` is step 3, `APPROVAL_REQUESTER_NOT_PERMITTED` step 4.

A request ends as `approved`, `declined`, `withdrawn` by the person who asked,
or `lapsed`: 72 hours went by, or something it rested on changed. The sweeper
`approvals.lapse` only tidies the queue. An approval checks the clock and the
record itself.

The audit row of the action has the approver as its actor and names who asked.

## What the database holds to

Postgres refuses these whatever the app does (migration 0060): an approval by
the person who asked, by the person it is about or after its time; a request
about one's own money; a second pending request of the same kind for the same
record; and any change to what was asked for or to a request that has ended.

## What it leaves out

- **Parts over more than a day**, or between two people who each stay below the
  amount.
- **One person with two accounts** counts as two people.
- More than two people, and amounts by role.
- A message to the second person. The console's home counts what waits.
- Approval for API keys, webhook endpoints and the outbox switches.
