# 0018: Reconciliation shows differences and books none

Status: accepted

Date: 2026-12-21

## Context

`health()` proves that the ledger agrees with itself. It cannot see a
payout the bank made twice, a fee it kept or a return the app never
heard of. Only the bank's own statement shows those.

A comparison like this goes wrong in known ways. It matches by amount
and date, pairs two strangers of $50.00 and hides both mistakes. It lets
a person post a correction to make the number zero. It cries wolf about
money that is only a day late. Or its test bank copies the ledger, and
the check can never fail.

## Decision

- **The bank first, on tables that name their source.** Only
  `plat:bank` dollars, with the cash of share orders, since fills move
  that account too.
- **Exact matches only.** Same direction, same cents, and a reference
  the bank, the broker or the app itself issued. The rules are pure
  functions over the records a line names, so property tests run the
  same code as production. SQL finds the candidates and never decides.
  A trigger checks each match again.
- **Dates come from the records**, not from the journal rows, because a
  journal has the database's time and the app has a clock of its own.
- **Late is not a break.** Three whole calendar days, and for a journal
  only once statements cover them.
- **The proof has a remainder.** `unexplained` is what is left after
  everything known, so a hole in the matching shows as money.
- **No posting from here.** A break is ended by the flow that owns the
  record, by two lines that cancel out, or by accepting the amount as a
  difference that stays visible. Every open break has one of these that
  can really happen, and a model test of random weeks holds it to that.
- **A code to end a break, though no money moves.** It ends the work on
  a difference, which is what somebody hiding one would want.
- **The mock bank writes its statements from the mock rails and the mock
  broker**, never from the ledger.

## Consequences

- An accepted fee stays in the difference for good. That is honest, and
  it grows. Booking fees needs a suspense account, a template and a
  second person's approval, in one later step.
- The proof reads all of the account's history each time.
- A broker that settles in a batch does not match: that needs many
  journals for one line.
- The opening balance of the first statement stands for all that came
  before it. Where it and the ledger differ, every day shows that amount
  as unexplained and says that it is from the start.
- A return for a transfer without the bank's reference cannot be booked.
  Its break ends as explained, once the customer is dealt with outside
  the app.
- In the demo, what a visitor moves is on no statement until after
  midnight UTC, so most visitors only see the breaks the world has.
