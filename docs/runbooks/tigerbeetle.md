# Runbook: the ledger in TigerBeetle

For an app that keeps its ledger in TigerBeetle
([how it works](../ledger-tigerbeetle.md)). With the ledger in Postgres
nothing here applies.

TigerBeetle holds the balances and has the last word on whether money
moved. Postgres holds everything else, and a register of the journals.
Two databases do not commit together, so one can be ahead of the other.
Background work compares them on every run (`ledger.tigerbeetle`,
`src/server/ledger/tigerbeetle/sweeper.ts`).

## Look first

`/ops/ledger` says whether the two agree, when they were last compared,
and for each difference what happened and what to do. The home of the
console counts those that are open for ten minutes or more, and so does
the `stuck` of a run.

`pnpm ledger:compare` compares them at once and lists the same. It gives
nothing back. Or ask Postgres what was found last:

```sql
SELECT type, kind, reference, found_at, claimed_at
  FROM ledger_differences
 WHERE ended_at IS NULL
 ORDER BY found_at;
```

A difference is never deleted. It gets an `ended_at` once it is over.

## TigerBeetle does not answer

`/api/health` answers 503 with `"ledger":"unreachable"`. So do balances,
withdrawals, orders and conversions, without that field, and `/ops/ledger`
cannot check the ledger. The log has `api.unavailable` for each such
request, and background work has the lines of its events and
`work.sweeper.failed`. They name `LedgerUnreachableError` for a read and
`LedgerOutcomeUnknownError` for a write.

1. Look at the replicas, and at the network between them and the app.
   `TIGERBEETLE_ADDRESSES` has all of them, in the order of the cluster.
   A wrong `TIGERBEETLE_CLUSTER_ID` also looks like this: TigerBeetle
   does not answer it.
2. If the replicas are well, count the clients. A replica answers 32 at a
   time by default, and leaves one more waiting without a word. Every
   process of the app is one, and so is every script.
3. A replica whose data file is gone comes back with `tigerbeetle
recover`, never with `tigerbeetle format`
   ([TigerBeetle's guide](https://docs.tigerbeetle.com/operating/recovering/)).

Nothing has to be repaired afterwards. A write without an answer may
have happened. The client sends the request again under the same key, or
the outbox runs the event again, and both find what is there. Requeue the
events that died meanwhile
([how](stuck-background-work.md)). The lock of a request that nobody sends
again is given back.

## The ledger is ahead of its record

TigerBeetle moved money and the step that moved it was not saved. The page
lists its journals as "Only in TigerBeetle". Until the step runs again,
every other decision about the record is refused with `LedgerAheadError`.
That is on purpose: a withdrawal must not be both settled and given back.
One decision is not refused: to give back a withdrawal whose settlement was
lost undoes the settlement too.

- **A step of background work** runs again by itself. If its event is
  dead, requeue it. A transfer or a conversion then ends as TigerBeetle has
  it, whatever the provider says by now. A transfer with the reason
  `ENDED_BY_LOST_RUN` ended like that: compare it with the bank's statement.
- **A decision of a member of staff** has to be made again, the same one.
  The refusal says what became of the money and names the button. If the
  page lists nothing for the record, the first decision moved no money, such
  as an approval.
- **An order whose event dies again** has a broker that took back a fill or an
  end it told of. Nothing in the app finishes it. Ask the broker for the order,
  and have an engineer look.
- **It is a fill:** `trade.buy.filled`, `trade.sell.filled` or
  `trade.settled`. The reference is the id of the fill, and Postgres does
  not know it yet. It ends when the order's step runs again, so look for a
  dead event of an order.
- **There is no such record in Postgres,** and it is no fill. Then Postgres
  is older than TigerBeetle. Go to
  [restoring Postgres](#postgres-was-restored-from-a-backup).

Never write to the ledger tables to make the two agree. A journal added by
hand hides what is missing.

## Locks of lost requests

A request locks the money and then its commit is lost. The customer has
less available and no withdrawal, order or conversion to show for it. If
the client sends the request again under the same key, the record takes the
lock over. If not, background work gives it back, on its first run after a
minute. The journal and the audit log say why
(`ledger.journal.reverted`).

A lock that is still there after ten minutes has a reason:

- The page says that there are more than five, or that Postgres was restored
  or a standby took over. See below.
- Background work is not running: the emergency stop is on, or nothing calls
  `/api/cron/tick`. The page says when the two were last compared.
- The log has `ledger.lock.not_given_back` with its reference, and why.
- None of these: a request is still open. Look for a transaction in Postgres
  that is minutes old.

### More than five at once

Then none is given back, because it is what a Postgres that went back in
time looks like. Find out which it is:

- **Postgres did go back.** Somebody restored a backup, or a standby took
  over that was behind. Often other journals are "Only in TigerBeetle" as
  well. Do not give the locks back: the money may have left. Go to
  [restoring Postgres](#postgres-was-restored-from-a-backup).
- **It did not.** The locks were all made within the same minutes, when
  Postgres or the network to it was down, and the log has the requests that
  failed. Give them back, with the number you looked at:

  ```bash
  pnpm ledger:compare --give-back 8
  ```

  If there are not exactly eight any more, it gives none back.

## Only in Postgres, or not the same in both

Neither ends by itself, and nothing repairs them.

- **Only in Postgres.** TigerBeetle said that it wrote the journal and does
  not have it. Turn on the
  [emergency stop](stuck-background-work.md#2-the-emergency-stop). Check
  that the app is connected to its own cluster, and whether a cluster was
  formatted anew.
- **Not the same in both.** The app writes one journal to both, so
  something else wrote one of them. Find out what before you correct
  anything.

When the sweeper fails with "TigerBeetle no longer has the last transfer
that was compared", it is one of the first kind: this TigerBeetle lost
data, or belongs to another database. No lock is given back until it is
the right one again.

## An ended session

A cluster keeps 64 sessions by default. One more client ends the session
that was quiet the longest
([sessions](https://docs.tigerbeetle.com/reference/sessions/)). The app
opens a new one and sends the call again, so there is nothing to do for
one. TigerBeetle's client writes `session evicted` to the output of the
process each time. When that comes again and again, too many processes are
connected. Run fewer of them, and never one for each request.

## Upgrades

The server first, then the app. A client cannot be newer than its server,
and each release says how old a client may be
([TigerBeetle's guide](https://docs.tigerbeetle.com/operating/upgrading/)).

1. Read the release notes from your version to the new one. Some versions
   have to be gone through one after another.
2. Try it on a copy with the integration tests: change the image in
   `docker-compose.yml`, and run
   `TEST_TIGERBEETLE=on pnpm test:integration src/server/ledger`.
3. Upgrade every replica. The cluster stops answering for a few seconds.
4. Then change `tigerbeetle-node` in `package.json`, and deploy the app.

There is no documented way back from an upgrade of the replicas. The app
can go back to its old client, as long as the server still takes it.

## Postgres was restored from a backup

TigerBeetle cannot go back with it. It has every journal since the backup,
and Postgres knows none of them, nor the records they belong to.

**Stop background work before anything runs on the restored database.**
Otherwise it starts on the old state at once:

- It runs old events again, and asks providers for what they did already.
- Customers and staff decide things about records that are older than what
  TigerBeetle knows, and are refused.

It gives no lock back. Postgres begins a new timeline when it is recovered
from a base backup and its log, and when a standby takes over, and the app
sees that. It cannot see a snapshot of the disk that was put back, or a dump
that was loaded into the same database. Step 4 is for those. From then on a lock
with no record may be of a request that Postgres forgot, and its money may
have left. It waits until a person has looked and says so with
`--give-back`.

The emergency stop alone is not enough. It is a row in Postgres, so the
restore puts it back to what it was.

1. Stop every process of the app, and the schedule that calls
   `/api/cron/tick`. The schedule and any request start background work.
2. Restore Postgres.
3. Turn on the emergency stop in the restored database, before the app
   starts: with the
   [script](stuck-background-work.md#without-the-console), from a machine
   that can reach it.
4. On a new server the app refuses to start, because it takes the database
   for a copy. The message says what to write in `ledger_store`. Do that
   for one database only, when the old one is gone for good.
   For a snapshot, or a dump in the same database, tell the app what it
   cannot see: `UPDATE ledger_sweep SET postgres = NULL`.
5. Start the app without the schedule. Customers can read and submit. The
   steps wait for background work.
6. Run `pnpm ledger:compare`. It lists every journal that Postgres lost and
   gives nothing back.
7. Go through the list with the statements of the bank, the broker and the
   issuer. For a lock with no other journal, ask them for its reference: it
   is the id of the transfer, the order or the conversion. This starter has
   no tool that writes a lost record again, so an engineer does it.
8. Give the remaining locks back with `--give-back` when none of them has
   left, or say `--give-back 0` when there are none. Until then no lock is
   given back. Then turn the stop off, and the schedule on.

A failover to a standby that was behind is a restore too, and nobody is
there to stop anything first. The locks wait all the same. Go through steps
6 to 8, two minutes after it at the earliest: a comparison leaves out what
is younger than a minute. With synchronous replication a failover loses
nothing, and `--give-back` with the number of locks is all there is to do.
