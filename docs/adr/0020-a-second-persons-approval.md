# 0020: A second person approves by carrying out a stored request

Status: accepted

Date: 2026-12-22

## Context

One person with a code could release a hold of any amount, end a parked
payout or make another admin. Step-up shows that it is really them. It
does not help when they are wrong, or dishonest.

The usual ways to add a second person go wrong in known ways. The
request is a flag on the record, and a changed record is approved as if
it had not changed. The approved action runs later, in a worker, and
fails or runs twice. The approver's own permission is checked, and
nobody notices that the person who asked was let go in between. Or one
admin gives a friend the role and has a second person.

## Decision

- **A request is a row of its own**, with the version of the record the
  person looked at. A different version cannot be approved.
- **The routes stay.** The same call acts at once below the amount and
  answers 202 with a request from it on. The server decides which, so a
  client cannot pick the easier way.
- **Approving is doing.** The action runs in the approval's transaction,
  through the functions a single person's action uses. The checks of each
  action were split from its execution for this, and run again for the
  person who asked, with their roles of that moment.
- **The approver needs one permission, not the action's.** So one admin
  and one reviewer are enough, and a small team can turn this on.
- **Giving a role that can act always needs two people** while the
  setting is on, whatever the amount. Without it the rest is no control.
- **The Travel Rule approval counts too.** It lets a send go, as a
  release does.
- **An environment variable, off by default.** On by default would lock
  out a team of one. A setting in the console could be turned off by the
  person it is there to stop.
- **The database refuses the worst.** Self approval, a late approval and
  a rewritten request are stopped by checks and a trigger.

## Consequences

- An admin can no longer fail a parked payout and accept the bank's line
  alone, from the amount on. Below it, and with the setting off, they can.
- A failed action shows to the person who approves, who may not know the
  record. The request stays, and the page links to the record.
- A request blocks another for the same record until it ends. Anyone who
  may decide can decline it.
- The audit row of the action has one actor, the person who approved,
  and names the other in its fields. A search by actor finds what a
  person asked for under the request, not under the record.
- Splitting a payment under the amount was not caught at first. Since
  [ADR 0025](0025-what-may-leave.md) what
  one person lets through in 24 hours is added up, each payment once.
