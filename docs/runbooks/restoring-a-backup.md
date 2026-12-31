# Runbook: restoring a Postgres backup

A payout made after the backup is gone from the app and still paid. The ledger
balances, because the payout's journals are gone too. No alert opens, and the
customer can withdraw the same money again. Keep the app closed until you have
compared.

With the ledger in TigerBeetle, start from
[its runbook](tigerbeetle.md#postgres-was-restored-from-a-backup).

## 1. Stop everything

1. Turn on the [emergency stop](stuck-background-work.md#2-the-emergency-stop), if
   the console still works. No more payouts go out.
2. Take the app offline at the host, and disable whatever calls `/api/cron/tick`.
   The stop does not hold customers back, and the app has no maintenance mode.
3. Make the old database read-only, as its owner, and keep it. It is your only list
   of what the backup lacks.

   ```sql
   ALTER DATABASE app SET default_transaction_read_only = on;
   SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = 'app' AND pid <> pg_backend_pid();
   ```

## 2. Restore next to it

Never over it. Point-in-time recovery loses minutes instead of a night, if your
host has it.

```bash
createdb app_restored
pg_restore --exit-on-error --dbname app_restored backup.dump
```

Before the app connects:

- Set the timeout from migration 0073 again. A dump drops it, and the migration does
  not run twice. Without it, a hung transaction can block a customer.

  ```sql
  ALTER DATABASE app_restored SET idle_in_transaction_session_timeout = '1min';
  ```

- Turn the stop on
  [by script](stuck-background-work.md#without-the-console), with `DATABASE_URL` on
  the restored one.
- `DELETE FROM auth_session;` or sessions you ended since the backup work again.

## 3. Find what is missing

In the old database, list what was asked for since:

```sql
SELECT id, customer_id, kind, rail, amount, state, idempotency_key
  FROM transfers WHERE created_at > '<time of the backup>' ORDER BY created_at;
```

Do the same for `orders` and `conversions`, then compare with the lists of the bank,
the custodian, the broker and the issuer. They have our id, or a key
such as `payout:<id>`. Records from before the backup
catch up by themselves.

Only the bank's side has a tool:
`reconciliationSweeper.run(getDb(), { now: new Date(), budgetMs: 60_000 })` from
`~server/reconciliation/sweeper` runs from a script while the stop is on. Lost
payouts become breaks of the type `unknown_at_bank`, up to the last statement.

Then what people decided:

```sql
SELECT at, actor_id, action, entity_type, entity_id FROM audit_log
 WHERE at > '<time of the backup>' AND actor_type <> 'system' ORDER BY id;
```

The restore undid it: freezes, removed roles, revoked API keys, new
passwords.

## 4. Enter what is missing

No screen or command does this. An engineer writes a script.

1. **Ask each provider how long it remembers an idempotency key.** Everything below
   relies on it, and so do the payouts that were waiting in the backup. If the
   backup is older than that, they go out twice.
2. Start the app on the restored database where only staff can reach it, with the
   stop still on. Repeat the decisions there, freezes first.
3. Call the function the API uses, with the customer, amount, account and
   **idempotency key** of the old row: `createDeposit` and `createWithdrawal`
   (`~server/transfers/create`), `placeOrder` (`~server/orders/place`),
   `requestConversion` (`~server/conversions/create`). The id is made from the
   customer and the key, so it must come out the same. If it does not, roll back.
4. Turn the stop off. The provider sees the old key and answers with the payment it
   already made, and the app books it. Money in has to settle before you can enter a
   payout that needs it.

A lost payout of a frozen customer parks with `CUSTOMER_NOT_PAYABLE`. Leave it until
the account is unfrozen, then carry on.

Rehearsed on the mocks with a payout, a deposit, a market order and a conversion, not
with a send on chain. That needs its address and Travel Rule details back first. Try
yours on a copy.

If the old database is gone, so are the keys and with them the ids. Freeze those
customers and settle each case with finance. There is no correcting journal.

## 5. Open again

1. Repeat step 3. Freeze every customer with something still unexplained.
2. Deploy with `DATABASE_URL` and `DATABASE_URL_UNPOOLED` on the restored database.
   Turn the scheduler on.
3. Watch the parked transfers, and `/ops/reconciliation` for the next few statements.
