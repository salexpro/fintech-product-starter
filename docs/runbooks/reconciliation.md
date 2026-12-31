# Runbook: reconciliation

`/ops/reconciliation` shows the days and the breaks, and each break says what to do.
This is for what the screen cannot do. [How it works](../reconciliation.md).

Do not edit the tables to make a day agree. Statements refuse it, and anything else you
change hides the difference.

## The import has stopped

A statement failed its checks. Nothing of it was kept, and later ones wait behind it.

```sql
SELECT last_sequence, last_error, failures, next_run_at
  FROM recon_sources WHERE source = 'bank';
```

| `last_error`                    | What to do                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `STATEMENT_SEQUENCE_GAP`        | One is missing in between. Get it from the bank                                  |
| `STATEMENT_OPENING_MISMATCH`    | It does not open where the last one closed. Ask. Corrections go on a later one   |
| `STATEMENT_CONTENT_CHANGED`     | The bank resent the last one with other content. Ask what changed. The old stays |
| `STATEMENT_LINES_DO_NOT_ADD_UP` | Probably the adapter. Compare its output with the bank's own document            |
| `STATEMENT_LINES_INVALID`       | The same: no amount, a repeated id, or a line outside the period                 |
| `STATEMENT_PERIOD_INVALID`      | The same: an empty or overlapping period                                         |
| `STATEMENT_WRONG_ASSET`         | Not in dollars. The adapter reads the wrong account                              |

It tries again every fifteen minutes and goes on by itself.

## No statement for 36 hours

First make sure that
[runs happen](stuck-background-work.md#ask-a-run-what-it-did) and the emergency stop is
off. Then read `last_error` as above. `PROVIDER_UNAVAILABLE` or `PROVIDER_TIMEOUT` is
the bank being down, any other provider code is the adapter or its settings, and no
error means the bank has not published anything: ask it.

No break opens for a missing statement. The days after it are simply unchecked.

## Booked twice by the bank, or an unknown bank line

Ask the bank, by reference and time. When it books the line back, that shows up as one
more unknown line. Open either and press **Pair with the line that cancels it**.

Many unknown lines at once, right after a restore, are payouts the backup did not know.
Stop and go to [restoring a backup](restoring-a-backup.md).

## Amounts differ

Usually a fee. Accept it once the bank confirms. The amount stays in the difference of
every later day, because the ledger has no account for fees.

## Missing in the ledger

The bank moved money the ledger has not booked. It depends on our record:

- **The transfer is parked:** resolve it the way the bank booked it
  ([a parked transfer](stuck-background-work.md#a-parked-transfer)).
- **The order is stuck:** [end it at the broker](stuck-background-work.md#a-stuck-order),
  which books the fills.
- **The transfer or order has ended:** nothing can book the line any more. Ask the bank
  to undo it. If there is nothing left to do, accept it as explained.
- **A returned deposit that staff kept settled:** that was final. Accept it. The loss is
  yours.
- **A return after the app stopped asking:** if the transfer has a bank reference, have
  the bank asked once more. The app then books the return, or parks the transfer if the
  customer has spent the money.

  ```sql
  UPDATE transfers SET next_attempt_at = now()
   WHERE id = '<transfer id>' AND state = 'settled';
  ```

- **A return for a transfer without a bank reference:** staff marked it settled after the
  bank's answer was lost. The update above does nothing here, and
  [the app cannot book it](../reconciliation.md#a-return-nothing-can-book). For a
  payout, the money is back with you and you owe it to the customer. For a deposit, the
  customer still has money the bank took back. Settle that outside the app with finance,
  then accept the break.

The break clears within about fifteen minutes of the ledger having the journal.

## Missing at the bank

Ask the bank by the reference on the transfer. A later statement may still have it. If
the bank never moved the money, the ledger is wrong, and there is no correcting journal.
Leave the break open and take it to engineering and finance. Accepting it would say that
nothing is left to do.

## A day that is "Not explained"

An amount that is neither a break nor waiting. Two possible causes:

- **Bank and ledger already differed at the first statement.** The page names the amount,
  and every day shows it. If the bank had money before the ledger's first journal, the
  ledger needs an opening journal, dated before that statement and with a template of its
  own. Otherwise compare the opening balance with everything the ledger moved before it.
- **The last check should have opened a break and did not.** That is a bug. This lists
  every side without a match or a break:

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

Ignore rows from the last three days, which are only waiting, and journals from before
the first statement, which its opening balance covers.
