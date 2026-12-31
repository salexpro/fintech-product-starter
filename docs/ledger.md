# The ledger

Every balance comes from a double-entry ledger. Code posts a journal, and the
journal moves the balances. The pure rules and the posting templates are in
`src/domain/ledger`, writing and reading in `src/server/ledger`.

The balances are in Postgres, the default, or in TigerBeetle
([choosing the store](#choosing-the-ledger-store)). What is said here about
balance rows and locks is about Postgres. The model and the journals are the
same in both.

## The model

A **journal** records one business event, such as "deposit settled". It has a
`kind`, a `reference` (the transfer, conversion, order or fill it belongs to)
and two or more **entries**. An entry is a debit or a credit of one asset, on
one bucket of one account. A journal balances for each asset on its own: dollars
never balance against tokens.

### Accounts

| Code               | Normal side | Holds                                                            |
| ------------------ | ----------- | ---------------------------------------------------------------- |
| `cust:<id>`        | credit      | What the platform owes one customer, in every asset              |
| `plat:bank`        | debit       | Dollars at the partner bank                                      |
| `plat:reserve`     | credit      | Dollars owed to holders of ACUSD                                 |
| `plat:circulation` | debit       | ACUSD that has been issued                                       |
| `plat:external`    | credit      | ACUSD held at addresses outside the platform                     |
| `plat:broker`      | debit       | Shares the broker holds for customers                            |
| `plat:clearing`    | debit       | Dollars the broker owes the platform for fills, net of its debts |

An entry on the normal side makes the balance grow, so a healthy balance is
positive on every account. `plat:clearing` is a net position and the only one
that may go negative.

### Buckets

| Bucket        | Meaning                                                               |
| ------------- | --------------------------------------------------------------------- |
| `available`   | Free to use now                                                       |
| `locked`      | Set aside for a request in flight; returns to `available` if it fails |
| `reserved`    | Held by the platform to back something, such as dollars behind ACUSD  |
| `due`         | Owed and waiting to be delivered or paid                              |
| `pending`     | On its way and not final: an unsettled deposit, an unconfirmed mint   |
| `circulation` | Stablecoin that exists                                                |

A move between two buckets is a journal like any other, so each change of state
leaves a trail. Customers see `available`, `locked`, and `pending`, which is
`pending` and `due` together.

## Postings by flow

One line is one pair of a debit and a credit. The templates are pure functions
in `src/domain/ledger/templates`.

### Deposit and withdrawal

```text
deposit.initiated           Dr plat:bank pending    Cr cust pending
deposit.settled             Dr cust pending         Cr cust available
                            Dr plat:bank available  Cr plat:bank pending

withdrawal.locked           Dr cust available       Cr cust locked
withdrawal.settled (USD)    Dr cust locked          Cr plat:bank available
withdrawal.settled (ACUSD)  Dr cust locked          Cr plat:external circulation
```

An ACUSD withdrawal does not change the supply. The tokens still exist, at an
address the platform does not hold.

### Conversion

```text
conversion.mint.locked     USD    Dr cust available                Cr cust locked
conversion.mint.reserved   USD    Dr cust locked                   Cr plat:reserve reserved
conversion.mint.submitted  ACUSD  Dr plat:circulation pending      Cr cust due
conversion.mint.confirmed  ACUSD  Dr plat:circulation circulation  Cr plat:circulation pending
                           ACUSD  Dr cust due                      Cr cust available

conversion.burn.locked     ACUSD  Dr cust available                Cr cust locked
conversion.burn.reserved   USD    Dr plat:reserve reserved         Cr plat:reserve due
conversion.burn.submitted  ACUSD  Dr plat:circulation pending      Cr plat:circulation circulation
conversion.burn.confirmed  ACUSD  Dr cust locked                   Cr plat:circulation pending
                           USD    Dr plat:reserve due              Cr cust available
```

**A mint's `reserved` and `submitted` are never posted apart**
([why](flows/conversion.md#the-ledger-four-steps-three-states)). When no
conversion is in flight, the dollars in `plat:reserve` equal the ACUSD in
`plat:circulation`.

### Trade (buy and sell shares)

```text
trade.buy.locked      USD     Dr cust available         Cr cust locked
trade.buy.filled      USD     Dr cust locked            Cr plat:clearing due
                      shares  Dr plat:broker available  Cr cust available
trade.buy.released    USD     Dr cust locked            Cr cust available

trade.sell.locked     shares  Dr cust available         Cr cust locked
trade.sell.filled     shares  Dr cust locked            Cr plat:broker available
                      USD     Dr plat:clearing due      Cr cust available
trade.sell.released   shares  Dr cust locked            Cr cust available

trade.settled (buy)   USD     Dr plat:clearing due      Cr plat:bank available
trade.settled (sell)  USD     Dr plat:bank available    Cr plat:clearing due
```

A fill is a journal of its own, with the fill's id as its reference. How its
cents are rounded and when the cash settles is in
[orders](flows/orders.md#the-cents-of-a-fill).

With settlement posted, the bank's cash equals what the platform owes in
dollars: every customer's dollars in every bucket, plus the reserve. That is why
the bank always covers a withdrawal.
`src/server/ledger/flows.integration.test.ts` checks it after every flow.

### Reverts

Every template has a `revert`: the same entries with the sides swapped, under
the kind `<kind>.reverted`, linked to the original. A failed flow reverts the
steps it completed, last one first. The originals stay, so the ledger shows what
was attempted and that it was undone. A journal can be reversed once.

## Invariants

The domain code checks these before it writes, where the error can be specific,
and Postgres checks them again:

| Rule                                                  | Database                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| A journal balances for each asset                     | Deferred constraint trigger `ledger_entries_balanced`                |
| A journal has at least two entries                    | Deferred constraint trigger `ledger_journals_has_entries`            |
| An entry amount is above zero                         | `CHECK ledger_entries_amount_check`                                  |
| An account bucket appears once per journal            | `UNIQUE ledger_entries_journal_line_key`                             |
| A customer balance never goes below zero              | `CHECK ledger_balances_customer_not_negative_check`                  |
| A platform balance has a floor of zero, unless exempt | `CHECK ledger_balances_platform_floor_check`                         |
| A customer account cannot be exempt from the floor    | `CHECK ledger_accounts_customer_rules_check`                         |
| A balance row cannot misstate its account's rules     | Foreign key `ledger_balances_account_rules_fk`                       |
| Journals and entries are never changed or deleted     | Triggers `ledger_journals_append_only`, `ledger_entries_append_only` |
| A journal is posted once                              | `UNIQUE` on `uniq_hash` and on `(kind, reference)`                   |
| A journal is reversed at most once                    | `UNIQUE` on `reverses_journal_id`                                    |

They hold for a script or a query typed by hand as much as for the app. With
TigerBeetle there are no balance rows: the two floors are flags on its accounts,
and the rows about journals and entries hold for the register in Postgres.

### What the database does not check

**Postgres does not tie a balance to its entries.** It refuses a customer
balance below zero, and that is a rule about one row. Somebody with direct write
access can change a balance without a journal, or insert a balanced journal that
moves no balance, and both commit. `post` keeps the two in step. A check once a
day compares them, and a difference raises the `ledger_off` alert
([alerts](alerts.md)). `/ops/ledger` runs the same check. Nothing stops the
change itself, so give no person and no script write access to these tables in
production.

Three more:

- `TRUNCATE` and schema changes, for which row triggers do not fire. The app's
  role should not have those privileges in production.
- A balanced pair of entries added to an old journal by hand. The triggers stop
  edits and not additions.
- That customers never see less than they are owed while a flow is under way.
  That depends on which journals are posted together, and
  `flows.integration.test.ts` walks them all.

## Posting

`post(tx, about, ...journals)` in `src/server/ledger` takes the journals of one
step and the record they are about. It runs in a savepoint of the caller's
transaction, locks every balance row it touches in one fixed order, and refuses
the lot with `InsufficientFundsError` if any balance would go below its floor.

- **A retry is safe.** A journal carries a hash of its kind, reference and
  entries, and posting it again answers `replayed: true` and moves nothing
  ([idempotency](adr/0005-four-layer-idempotency.md)).
- **The same event with another amount is a bug,** and throws
  `JournalConflictError`.
- **Posts on the same rows queue up** and do not deadlock. That holds for a
  transaction that posts once, so a flow collects the journals of a step and
  posts them with one call.
- **A lock is the last write.** A request that sets money aside writes its
  record, transition, audit row and event first, and posts the lock last
  (`postNew`). Nothing can fail after it, and a refused lock takes the rest
  back.
- **A decision that moves nothing is posted too,** with no journals. In Postgres
  that does nothing. In TigerBeetle it keeps a lost run that decided something
  else from landing later ([turns](ledger-tigerbeetle.md#turns)).
- **Every reference is a UUID,** made so that a run that starts over has the
  same one (`src/server/db/record-id.ts`).

## What a chart is read from

No table keeps a customer's total. It is worked out when it is asked for
(`src/server/portfolio`, [ADR 0024](adr/0024-totals-are-worked-out.md)).

- **The total of now** is `available`, `locked` and `due` of each asset at its
  price of now, each rounded down to the cent. A `pending` deposit does not
  count, since the bank may send it back.
- **The past** is what the customer has now with every change since then taken
  back, at the prices of that moment. So the line ends at the total beside it.
- **A change has the date of its record,** when the transfer settled or the
  broker filled, and not `posted_at`.
- **Money in and out** is every journal but those of trades and conversions. A
  new kind counts as money from outside until you say otherwise, and never as a
  gain.
- **Cost** is the average cost, from the fills since the position was last zero
  (`costOf`). It is there to look at, and not for a tax return.

With TigerBeetle a balance can be ahead of the entries for a moment
([what a chart shows then](ledger-tigerbeetle.md#what-a-chart-shows-meanwhile)).

## The order of locks

Two transactions that take the same two locks in another order deadlock. So
everything takes them in this order, and leaves out what it does not need:

1. **The record**: a transfer, a hold, an order, a conversion. A Travel Rule
   record goes with its transfer.
2. **The customer's row.** These take it:
   - a request of the customer that moves money or adds an address
     (`requireCapability`);
   - each hand-over to a provider, until the provider has answered
     (`holdStanding`);
   - whoever adds up what the customer moved, or changes the sum: a deposit that
     settles or comes back, a sale that fills, staff who let money go
     (`lockCustomerMoney`);
   - a freeze and an unfreeze (`lockCustomer`);
   - each step of a recovery (`lockPerson`), which takes the user's row right
     after. Sessions, waiting sign-ins, the authenticator and backup codes come
     after both.
3. **A request for a second approval.**
4. **The address of a send.**
5. **The ledger**: the balance rows of a post, sorted by account, asset and
   bucket.

What belongs to one request alone, its idempotency record and its step-up grant,
comes before all of them. `lock-order.integration.test.ts` in
`src/server/customers` holds the flows to this order.

**Nobody shares the customer's row.** Two that shared it and then both wanted it
alone would wait for each other for ever. Postgres also lets those who share a
row pass whoever waits for all of it, so a freeze would wait for as long as new
payouts kept coming.

The price: **the provider calls for one customer go one at a time.** While a
bank takes five seconds, that customer's next payout waits, and so does the run
of background work that stands in line for it.

The row is taken with `FOR NO KEY UPDATE`, so rows that only point at the
customer can be written meanwhile. Business onboarding takes `FOR UPDATE`,
because it changes the kind of the customer, and other tables point at that too.

## Checking the ledger

`health(db)` returns three lists, all empty when the ledger is right: assets
whose entries do not sum to zero, journals that do not balance, and balances
that differ from the sum of their entries. It reads every entry, so run it from
a job. The daily check gives each read five seconds, and a ledger that has grown
past that raises `ledger_unproven`.

Whether the ledger agrees with the bank is another question, answered by
[reconciliation](reconciliation.md).

`createBook()` is the same model in memory. The contract test of a ledger store
posts a random run of journals to the store and to a book, and requires the same
outcomes and balances from both.

## Choosing the ledger store

The choice is made once, before the first start, and holds for every flow. In
Postgres a money move commits together with its record. In TigerBeetle it does
not, and in return posts on a busy account do not wait for its row.
[ADR 0013](adr/0013-ledger-store.md) says how to choose, and
[the ledger in TigerBeetle](ledger-tigerbeetle.md) what it takes.
