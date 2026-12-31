# Runbook: the ledger in TigerBeetle

Only for `LEDGER_STORE=tigerbeetle` ([how it works](../ledger-tigerbeetle.md)).

TigerBeetle has the balances and the last word on whether money moved. Postgres has
the records and a register of the journals. The two cannot commit together, so one
can be ahead. Background work compares them on every run.

`/ops/ledger` lists each difference with what to do. `pnpm ledger:compare` compares
them now and lists the same, without changing anything.

Never write to the ledger tables to make the two agree. It hides what is missing.

## TigerBeetle does not answer

`/api/health` is 503 with `"ledger":"unreachable"`, and nothing that touches a
balance works.

1. Check the replicas and the network to them. `TIGERBEETLE_ADDRESSES` lists all of
   them in cluster order. A wrong `TIGERBEETLE_CLUSTER_ID` looks exactly like an
   outage: TigerBeetle does not reply to it.
2. Replicas fine? Count the clients. A replica serves 32 by default and leaves the
   next one waiting in silence. Every app process and every script is one.
3. A replica that lost its data file comes back with `tigerbeetle recover`, never
   with `tigerbeetle format`
   ([guide](https://docs.tigerbeetle.com/operating/recovering/)).

Afterwards, [requeue](stuck-background-work.md#3-a-dead-event) the events that died.
Nothing else needs repair: unanswered writes are sent again under the same key.

## The ledger is ahead of its record

Listed as "Only in TigerBeetle". The money moved and the step that moved it was
lost before Postgres saved it. Until that step runs again, other decisions on the
record are refused, so a withdrawal cannot be both settled and given back.

- **Background work** repeats its step by itself. If the event is dead, requeue it.
  The record then ends the way TigerBeetle has it. A transfer that ends with
  `ENDED_BY_LOST_RUN` should be checked against the bank's statement.
- **A staff decision** has to be made again, the same one. The refusal names the
  button.
- **A fill** (`trade.buy.filled`, `trade.sell.filled`, `trade.settled`) has the id of
  the fill as its reference, which Postgres does not know yet. Look for a dead event
  of an order. If that event dies again, the broker has withdrawn a fill it reported.
  Ask the broker, and get an engineer.
- **No such record in Postgres, and not a fill?** Then Postgres is older than
  TigerBeetle. Go to [a restored Postgres](#postgres-was-restored-from-a-backup).

## Locks of lost requests

A request locked money and its commit was lost. The customer has less available and
nothing to show for it. Background work gives such locks back after about a minute.
If one is still there after ten, look for:

- background work that is not running, or the emergency stop,
- `ledger.lock.not_given_back` in the log,
- a transaction in Postgres that has been open for minutes.

**More than five at once are not given back**, because that is what a Postgres that
went back in time looks like. Decide which it is:

- Postgres was restored, or a standby that lagged took over: the money may have left.
  Go to [the last section](#postgres-was-restored-from-a-backup).
- It was not, and the locks all date from one outage: give them back, with the number
  you looked at. If the count has changed, nothing happens.

  ```bash
  pnpm ledger:compare --give-back 8
  ```

## Only in Postgres, or not the same in both

Neither repairs itself.

- **Only in Postgres:** TigerBeetle confirmed a journal and no longer has it. Turn on
  the [emergency stop](stuck-background-work.md#2-the-emergency-stop). Is the app on
  its own cluster? Was one formatted again? "TigerBeetle no longer has the last
  transfer that was compared" means the same.
- **Not the same in both:** something other than the app wrote to one of them. Find
  out what before you correct anything.

## Sessions and upgrades

`session evicted` in the output, again and again, means too many processes. A cluster
keeps 64 by default. Never run one for each request.

### Upgrades

Server first, then the app: a client cannot be newer than its server
([guide](https://docs.tigerbeetle.com/operating/upgrading/)).

1. Read the release notes in between. Some versions cannot be skipped.
2. Change the image in `docker-compose.yml` and run
   `TEST_TIGERBEETLE=on pnpm test:integration src/server/ledger`.
3. Upgrade every replica. Expect a few seconds without answers. There is no
   documented way back.
4. Change `tigerbeetle-node` in `package.json` and deploy.

## Postgres was restored from a backup

TigerBeetle does not go back with it. It has journals whose records Postgres has
never heard of.

1. Stop every app process and the scheduler. Any request starts background work, and
   that would run old events against the old state.
2. Restore Postgres, and
   [set again what a dump drops](restoring-a-backup.md#2-restore-next-to-it).
3. Turn the emergency stop on in the restored database
   [by script](stuck-background-work.md#without-the-console), before the app starts.
   The restore put that switch back to what it was.
4. In a new database the app refuses to start, because it looks like a copy. The
   error says what to write to `ledger_store`. Do it for one database only, once the
   old one is out of use for good. After a disk snapshot, or a dump loaded into the
   same database, the app cannot tell. Say it:
   `UPDATE ledger_sweep SET postgres = NULL`.
5. Start the app without the scheduler. Customers can read and submit again.
6. Run `pnpm ledger:compare`. It lists every journal Postgres lost.
7. Check each against the bank, the broker, the custodian and the issuer. A
   journal's reference is the id of the transfer, order or conversion. Then
   [enter what is missing](restoring-a-backup.md#4-enter-what-is-missing).
8. Give back the locks whose money never left, with `--give-back <number>`, or with
   `--give-back 0` if there are none. Until then every lock stays. Then turn the
   stop off and the scheduler on.

A failover to a lagging standby is the same thing without the warning. Wait two
minutes and do steps 6 to 8. With synchronous replication nothing was lost, and
`--give-back` with the count is enough.
