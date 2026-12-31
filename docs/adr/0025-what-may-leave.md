# 0025: What may leave is worked out when it is asked for, behind the customer's row

Status: accepted

Date: 2026-12-26

## Context

Every customer had the same largest amount per transfer, so a thousand small
withdrawals passed. A deposit that arrived a minute ago could leave on chain
at once, while the bank can take it back for weeks. And one member of staff
could release a large payment in parts that each stayed below the amount
that takes two people.

All three need sums over time. Such sums go wrong in known ways:

- A counter beside the transfers drifts from them. One path that ends a
  transfer forgets to give the part back, and nobody can say what the right
  number is.
- A counter per calendar day lets twice the limit through around midnight.
- Two requests at the same moment both read a sum with room for one.

## Decision

- **No counter.** The transfers themselves are added up, each time somebody
  asks. A transfer that fails, is rejected or comes back gives its part back
  because it is no longer counted, and there is nothing to keep in step.
- **The windows roll**, over 24 hours and 30 days, to the millisecond.
- **The rules are pure.** They are given the transfers, the balance and the
  time. The query leaves out only what can take no room, and decides nothing.
- **The customer's row is the lock.** Whoever adds up what a customer moved,
  or changes what that comes to, takes it first and holds it to the commit.
  One order of locks holds everywhere
  ([the ledger](../ledger.md#the-order-of-locks)).
- **A new deposit is held by a date and not by a balance of its own.** The
  ledger keeps showing it as available, because it is: it can be traded and
  converted. Only what leaves looks at the date.
- **Cover is dollars and ACUSD, not shares.** A return is taken from the
  dollars, and a price can fall before the bank asks.
- **Money from a sale of shares is held by a date too,** the day the broker
  named with the fill. For a payout in dollars nothing covers it, since they
  are not there yet. The journal of that cash stays with the fill: to post it
  on the day would take a job of its own, and reconciliation would have to
  follow it. With a real broker its report does that
  ([settlement](../flows/orders.md#settlement-of-the-cash)).
- **The level of a customer comes from a date**, unless staff set one. So
  nothing has to run on the thirtieth day.
- **What staff let through alone is read from the audit log.** It is written
  with each action and cannot be changed, and it knows who acted and whether
  a second person approved.

## Consequences

- What one customer asks for goes one after the other, and waits while a
  provider is called for them (ADR 0026). Two customers never wait for each
  other's requests.
- Each request reads the customer's transfers of the last 30 days. For
  somebody who sends thousands a month that is thousands of rows. A sum per
  day would then be worth its trouble.
- A return of a deposit that was converted waits for a person, since the
  ledger takes it from the dollars. The value is still on the platform.
- With the ledger in TigerBeetle the balance is asked inside the
  transaction, and it can be ahead of a transfer whose run was lost. The
  difference counts as held until the run is made up for.
- A customer who sends ACUSD cannot use a limit meant for dollars, or the
  other way round: there is one sum. Limits per rail would need more of them.
- A level that is lowered can leave a customer over their limit. Nothing is
  undone, and nothing more leaves until the window has moved on.
- The limits do not know a person who opens a second account, or two people
  who act together.
