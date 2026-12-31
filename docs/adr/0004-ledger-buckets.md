# 0004: A double-entry ledger with balance buckets

Status: accepted

Date: 2026-11-29

## Context

A money product has to answer two questions at any moment: how much does
this customer have, and why. A `balance` column that handlers add to and
subtract from answers the first and loses the second. It also has no
defence against the usual failures: a retry that applies twice, two
requests that both read the old balance, a step that fails halfway
through a flow.

Money is also rarely just "there" or "not there". A deposit has been
sent but has not settled. A withdrawal has been requested but is waiting
for a screening decision. Stablecoin has been submitted to the chain but
is not confirmed. If the system cannot represent those states, the
interface ends up showing success too early.

## Decision

Balances come from a double-entry ledger with four tables.

- **`ledger_journals`**: one row per business event, with a `kind`, a
  `reference` and a unique `uniq_hash`.
- **`ledger_entries`**: the lines of a journal. Append-only.
- **`ledger_accounts`**: one account per customer and a fixed set of
  platform accounts. Each has a normal side.
- **`ledger_balances`**: the running balance per account, asset and
  bucket. It is a cache of the entries, updated in the same transaction.
  With the ledger in TigerBeetle this table stays empty, and TigerBeetle
  has the balances ([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).

Three choices shape it.

**Buckets.** A balance is split into `available`, `locked`, `reserved`,
`due`, `pending` and `circulation`. A flow is a series of journals that
move value between buckets: lock, reserve, submit, confirm. Each step
that can fail has a journal that undoes it.

**Balanced per asset.** A journal's debits equal its credits for each
asset separately. A conversion is two balanced legs, one in dollars and
one in ACUSD, not dollars against tokens.

**Normal side per account.** Balances are stored on the account's normal
side, so a healthy balance is positive on every account and one rule
covers them all: no balance below zero, except on an account that is
explicitly a net position.

The invariants are enforced in the database as well as in the code:
`CHECK` constraints for the balance floors, a deferred constraint
trigger for balanced journals, and triggers that reject `UPDATE` and
`DELETE` on journals and entries. `docs/ledger.md` lists them all.

Posting templates are pure functions in `src/domain/ledger/templates`.
A handler never assembles entries itself: it calls the template for the
event and posts the result.

## Alternatives

- **A balance column with an activity log.** Simple, but the log and the
  balance can drift, and nothing forces a transfer to take from one place
  what it gives to another.
- **One signed balance per account, with no buckets.** Pending and locked
  amounts then need side tables or status flags on other records, and
  "what can the customer spend" becomes a query across several of them.
- **A dedicated ledger service or database.** A good fit when a few
  accounts are busy. For a starter it adds a system to run, and the
  transaction that moves money could no longer include the transfer row,
  the audit row and the outbox event. [ADR 0013](0013-ledger-store.md)
  makes the ledger store a choice made when the app starts, and says when
  to choose TigerBeetle instead.

## Consequences

- Every balance can be explained from entries, and `health()` verifies
  that the cache matches them.
- The customer's "available" figure is one row, not a calculation.
- A flow that fails is undone with journals, so history keeps both the
  attempt and the reversal.
- Writing a new flow means writing its posting table first. That is
  slower than `balance += amount`, and it is the point.
- Hot accounts serialize in Postgres. Every journal that touches
  `plat:bank` locks its balance rows, so the throughput of one account is
  bounded by how fast those transactions commit. The fix when that matters
  is to shard the platform account or batch its postings, not to drop the
  lock.
- Balance rows are locked in a fixed order, all those of a commit point
  at once, so concurrent posts wait for each other and do not deadlock.
