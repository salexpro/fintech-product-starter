# Runbook: reconciliation

Under "Needs attention" the home of the console has the open breaks as
"Differences with the bank", and says when the bank's statements do not come
in. `/ops/reconciliation` has the days and the breaks, and each break says
what to do. This page is for what the screen cannot do.
[How it works](../reconciliation.md).

## The import has stopped

The page says "The import of bank statements has stopped", and a run
counts `reconciliation.bank` as `stuck`. A statement did not pass its
checks. Nothing of it was kept, and the later ones wait.

```sql
SELECT last_sequence, last_error, failures, next_run_at
  FROM recon_sources WHERE source = 'bank';
```

| `last_error`                    | What it means                                                 | What to do                                                |
| ------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------- |
| `STATEMENT_SEQUENCE_GAP`        | A statement between the last one and this one is missing      | Get the missing one from the bank                         |
| `STATEMENT_OPENING_MISMATCH`    | It does not open where the last one closed                    | Ask the bank. A correction belongs on a later statement   |
| `STATEMENT_LINES_DO_NOT_ADD_UP` | Lines are missing, or an amount was read wrong                | Compare the adapter's answer with the bank's own document |
| `STATEMENT_LINES_INVALID`       | A line has no amount, is outside the period, or repeats an id | The same                                                  |
| `STATEMENT_CONTENT_CHANGED`     | The bank sent the last statement again with other content     | Ask the bank what changed. The imported one stays         |
| `STATEMENT_PERIOD_INVALID`      | The period is empty or overlaps the last one                  | Compare the adapter's answer with the bank's own document |
| `STATEMENT_WRONG_ASSET`         | It is not in dollars                                          | Check which account the adapter reads                     |

The check is made again every fifteen minutes, so once the bank or the
adapter gives a good statement, the import goes on by itself. Do not
edit the tables: statements refuse it, and a number put in by hand hides
the gap.

## No statement for 36 hours

1. Look at the last run
   ([ask a run what it did](stuck-background-work.md#ask-a-run-what-it-did)).
   When no run happens, or the emergency stop is on, start there.
2. `last_error` with `PROVIDER_UNAVAILABLE` or `PROVIDER_TIMEOUT` means
   the bank does not answer. It is tried again by itself. Any other
   code there is a fault of the adapter or its settings.
3. No error means the bank has not published it. Ask the bank.

No break opens for a missing statement, so the breaks stay true
meanwhile. The days after it are not checked.

## Booked twice by the bank, or an unknown bank line

Ask the bank about the line, by its reference and the time it was
booked. When the bank books it back, the opposite line is on a later
statement as one more unknown bank line. An admin then opens either
break and presses **Pair with the line that cancels it**.

## Amounts differ

Ask the bank whether it kept a fee. An admin then accepts it. When the
ledger's side was accepted earlier as missing at the bank, this break
holds only the line that came since, and is accepted as explained. It stays
in the difference of every later day, as accepted, since the ledger has
no account for fees yet.

## Missing in the ledger

- **The transfer is parked.** Open it and resolve it the way the bank
  booked it ([a parked transfer](stuck-background-work.md#a-parked-transfer)).
  A return the customer cannot cover stays parked until they can.
- **The order is stuck.** End it at the broker, which books the fills
  the broker has ([a stuck order](stuck-background-work.md#a-stuck-order)).
- **The transfer or the order has ended here.** Nothing can book the
  line. Ask the bank to undo it. A return of the same amount under the
  same reference cancels it out. If the cause is known and nothing is
  left to do, an admin accepts it as explained.
- **The bank returned it, and a person kept the deposit settled.** That is
  final: do not have the bank asked again. An admin accepts the break as
  explained. The platform bears the loss.
- **The bank returned it after the app stopped asking,** and nobody kept it.
  Look at the bank's reference on the transfer's page. If there is one, have the bank
  asked once more. The app books the return as it would have in time:

  ```sql
  UPDATE transfers SET next_attempt_at = now()
   WHERE id = '<transfer id>' AND state = 'settled';
  ```

  When the customer has spent a returned deposit, the transfer is parked
  instead, and is resolved from its page.

- **The bank returned it, and the transfer has no bank reference.** It is
  one that staff marked settled after the bank's answer was lost. Do not
  run the update above: with no reference there is nobody to ask, and it
  changes nothing. The app cannot book this return
  ([why](../reconciliation.md#a-return-nothing-can-book)). Raise it with
  engineering and finance. For a payout, the money is back in the
  platform's account and the customer is owed it. For a deposit, the customer still has money the
  bank took back. Once that is settled with the customer outside the app,
  an admin accepts the break as explained. The amount stays in the
  difference of every later day.

A check clears the break once the ledger has the journal, within about
fifteen minutes of background work running.

## Missing at the bank

Ask the bank for the movement, by the reference on the transfer's page.
If a later statement has it, the break clears. If the bank never moved
the money, the ledger is wrong. This version has no correcting journal,
so leave the break open, and raise it with engineering and finance: an
accepted break would say that nothing is left to do.
On a local database, money from `pnpm persona:fund` ends up here, since
no bank is behind it.

## A day that is "Not explained"

An amount is left that is no break and does not wait. A side whose time
has just run out is not the cause: it waits until the next check has
made a break of it. So it is one of two things:

- The bank and the ledger differed already when the first statement
  began. The page names the amount, "Of that, from before the first
  statement", and every day shows it. If the bank had money before the
  ledger's first journal, it needs an opening journal, through a template
  of its own and dated before that statement. If not, compare the opening
  balance with the ledger's movements up to that moment: something from
  before is missing or wrong on one side. A movement that was on its way
  then leaves the amount once its line comes.
- The last check should have opened a break and did not, which is a bug.

List both sides that have neither a match nor a break:

```sql
SELECT 'bank' AS side, l.id, l.booked_at AS at, l.direction, l.amount, l.kind
  FROM external_statement_lines l
 WHERE NOT EXISTS (SELECT 1 FROM recon_matches m WHERE m.line_id = l.id)
   AND NOT EXISTS (SELECT 1 FROM recon_breaks b WHERE b.line_id = l.id)
UNION ALL
SELECT 'ledger', j.id, j.posted_at,
       CASE e.direction WHEN 'debit' THEN 'in' ELSE 'out' END, e.amount, j.kind
  FROM ledger_entries e
  JOIN ledger_accounts a ON a.id = e.account_id AND a.code = 'plat:bank'
  JOIN ledger_journals j ON j.id = e.journal_id
 WHERE e.asset = 'USD' AND e.bucket = 'available'
   AND NOT EXISTS (SELECT 1 FROM recon_matches m WHERE m.journal_id = j.id)
   AND NOT EXISTS (SELECT 1 FROM recon_breaks b WHERE b.journal_id = j.id)
 ORDER BY at;
```

The time of a journal here is when its row was written. The proof goes
by the record behind it
([the two sides](../reconciliation.md#the-two-sides)). Rows from the last
three days are only waiting, and journals from before the first
statement are in its opening balance.
