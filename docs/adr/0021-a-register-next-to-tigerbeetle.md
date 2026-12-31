# 0021: TigerBeetle decides, and Postgres keeps a register

Status: accepted

Date: 2026-12-23

## Context

With the ledger in TigerBeetle ([ADR 0013](0013-ledger-store.md)) one
money move is written to two databases, and they do not commit together.
A process can die between the two writes. A commit can be lost. A
request that everybody has given up on can still arrive.

The usual answers go wrong in known ways:

- **Commit the record, then move the money.** The record says that money
  moved before it did, and a refusal for lack of funds comes after the
  customer was told yes.
- **Move the money under a random id.** A run that starts over has
  another id, and moves it twice.
- **One id for each journal.** Each journal then happens once, and that is
  all. To settle a payout and to give it back are two journals. A run that
  settles is lost with its write on the way, the next run gives the money
  back, and both land. The limit on the balance does not see it when the
  customer has a second withdrawal: the money of that one is taken.
- **Call a lock abandoned after some time.** The request was only slow,
  and pays out money that nothing holds any more.

## Decision

- **TigerBeetle has the last word on whether money moved.** It holds the
  balances and their limits. Postgres keeps `ledger_journals` and
  `ledger_entries` as a register of what was posted. The register holds no
  balance, and refuses nothing for lack of funds.
- **The money moves after the register is written, and before the commit.** A
  post writes the register, then sends all its journals as one linked chain,
  and the caller commits after that. So a lost
  run leaves only one kind of trace: journals that TigerBeetle has and
  Postgres does not know.
- **Ids are worked out.** The id of a transfer is a hash of the event, the
  leg and the attempt. The id of an account is a hash of what it is. A run
  that starts over sends the same ids, and nothing has to be stored for it.
- **Every decision about a record takes a turn.** The posts about a
  transfer, an order or a conversion are numbered. Postgres counts those
  that committed, and TigerBeetle gives each number out once. Two runs that
  start from the same state ask for the same number, and one gets it. A
  change of state that moves no money takes a turn too, because it rules out
  others that do.
- **Whoever comes next finishes what a lost run left.** That is the client
  with the same key, the outbox, or a person. The same decision takes the
  journals over. Another one is refused until the first is made again. When
  background work would decide something else by now, the record ends as
  TigerBeetle has it.
- **One thing is put right with nobody asking: the lock of a lost
  request.** A job writes the lock in the register first and commits. Then
  it gives the money back. The register has room for one owner, so
  Postgres decides whose the lock is, and no clock does.
- **All else that differs is written down and shown.** Nothing repairs it.

[How it works](../ledger-tigerbeetle.md) has each step, and the test that
holds it.

## Alternatives

- **Ids that are stored, and a map of accounts.** TigerBeetle advises ids
  that increase over time, and says that random ones are much slower.
  Hashes are random in this sense. Stored ids have to be committed before
  the first attempt, which is one more commit for each step, and a second
  table maps the accounts. Neither helps against two decisions.
- **Two-phase transfers with a timeout.** A pending transfer is posted or
  voided once, which is what a payout needs, and the timeout frees a lock
  that was left behind. But a lock here waits for a review, for the Travel
  Rule or for a bank, for days. If it runs out after the bank took the
  payout, the customer spends money that is already leaving. Without the
  timeout it still does not fit an order, whose lock is spent by many
  fills, or a return after the money has settled.
- **Everything in TigerBeetle, and no register.** The fastest. Support,
  the ops console and the reconciliation with the bank read journals with
  SQL, and would need another source. It also gains less than it seems
  here: each money move writes its record, its state change and its event
  to Postgres anyway.
- **Change data capture.** TigerBeetle can stream its transfers to a
  message broker, at least once, and a consumer could write the register
  later. This takes the journals out of the request. It adds a broker, and
  a register that is behind. The turns stay needed. For a team that needs
  more speed than this design has, it is the next step.

## Consequences

- **The price is speed.** Each post waits for two databases, one after the
  other, and still writes its journals to Postgres. TigerBeetle's own docs
  say that a transfer should not need the general purpose database, because
  that one then sets the limit. Here it does. What is gained is that posts
  no longer queue for the balance row of a busy account. Where they would
  not have met on one, this is slower than Postgres alone.
  `pnpm ledger:bench` measures both stores on your own machine, and the same
  transfers in TigerBeetle alone. To split the busy account in Postgres
  ([ADR 0004](0004-ledger-buckets.md)) is the first thing to try.
- A balance can be ahead of its record. A customer whose request was lost
  sees less money available and no withdrawal, for a minute or longer.
- A journal that only TigerBeetle has is in no list of journals and in no
  reconciliation until it is registered.
- A Postgres that is restored from a backup is behind TigerBeetle, which
  cannot go back with it. A person goes through the difference by hand
  ([the runbook](../runbooks/tigerbeetle.md#postgres-was-restored-from-a-backup)).
- A new flow has to post every change of state, also one that moves
  nothing. No constraint catches one that forgets.
- `ledger_turns` has a row for each record that ever posted, and each post
  writes it.

## Sources

TigerBeetle's documentation at version 0.18.1, read on 23 December 2026:
[system architecture](https://docs.tigerbeetle.com/coding/system-architecture/),
[data modeling](https://docs.tigerbeetle.com/coding/data-modeling/),
[two-phase transfers](https://docs.tigerbeetle.com/coding/two-phase-transfers/)
and [change data capture](https://docs.tigerbeetle.com/operating/cdc/).
