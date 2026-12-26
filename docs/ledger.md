# The ledger

Every balance in the product comes from a double-entry ledger. Nothing
edits a balance directly: code posts a journal, and the journal moves the
balances. This page describes the model, the journal each flow posts and
the rules the database enforces.

- Pure rules and posting templates: `src/domain/ledger`
- Writing and reading: `src/server/ledger`
- Tables: `src/server/db/schema/ledger.ts`
- Triggers: `src/server/db/migrations/0002_ledger_guards.sql`

The balances are in Postgres, the default, or in TigerBeetle
([choosing the store](#choosing-the-ledger-store)). The model and the
journals are the same. What this page says about balance rows and locks is
about Postgres.

## The model

A **journal** records one business event, such as "deposit settled". It
has a `kind`, a `reference` (the transfer, conversion, order or fill it
belongs to) and two or more **entries**.

An **entry** is one line: an amount of one asset, on the debit or credit
side of one bucket of one account. Amounts are positive `bigint` minor
units (see [ADR 0003](adr/0003-money-as-bigint.md)).

A journal must **balance for each asset**: its debits equal its credits
in USD, and separately in ACUSD, and so on. Dollars never balance
against tokens.

### Accounts

| Code               | Normal side | May go negative | Holds                                                            |
| ------------------ | ----------- | --------------- | ---------------------------------------------------------------- |
| `cust:<id>`        | credit      | never           | What the platform owes one customer, in every asset              |
| `plat:bank`        | debit       | no              | Dollars at the partner bank                                      |
| `plat:reserve`     | credit      | no              | Dollars owed to holders of ACUSD                                 |
| `plat:circulation` | debit       | no              | ACUSD that has been issued                                       |
| `plat:external`    | credit      | no              | ACUSD held at addresses outside the platform                     |
| `plat:broker`      | debit       | no              | Shares the broker holds for customers                            |
| `plat:clearing`    | debit       | yes             | Dollars the broker owes the platform for fills, net of its debts |

Every account has a **normal side**. An entry on that side makes the
balance grow, and an entry on the other side makes it shrink. A healthy
balance is therefore a positive number on any account: `plat:bank` shows
the cash that is there, and a customer account shows what the customer
has.

`plat:clearing` is the one account that may go negative. It is a net
position: positive when the broker owes the platform, negative when the
platform owes the broker.

Customer accounts are opened with `openCustomerAccount`, which
`openCustomer` calls when a user is given the customer role. `<id>` is
the id of the row in `customers`. Platform accounts are created by
`pnpm db:seed`.

### Buckets

A balance is split into buckets that say what state the value is in.

| Bucket        | Meaning                                                               |
| ------------- | --------------------------------------------------------------------- |
| `available`   | Free to use now                                                       |
| `locked`      | Set aside for a request in flight; returns to `available` if it fails |
| `reserved`    | Held by the platform to back something, such as dollars behind ACUSD  |
| `due`         | Owed and waiting to be delivered or paid                              |
| `pending`     | On its way and not final: an unsettled deposit, an unconfirmed mint   |
| `circulation` | Stablecoin that exists                                                |

A balance row is one account, one asset and one bucket. Moving value
between two buckets of the same account is a journal like any other, so
each state change leaves a trail.

A customer is shown three figures per asset, by `GET /api/v1/balances`:
`available`, `locked`, and `pending`, which is the `pending` and `due`
buckets together. Both mean "on its way to you, not spendable yet".

## Postings by flow

Each row is one entry. `Dr` is a debit and `Cr` a credit. `cust` is the
customer's account. Templates live in `src/domain/ledger/templates`, and
each one is a pure function from the event to its journal.

### Deposit (bank transfer in, dollars)

| Journal             | Side | Account     | Bucket      |
| ------------------- | ---- | ----------- | ----------- |
| `deposit.initiated` | Dr   | `plat:bank` | `pending`   |
|                     | Cr   | `cust`      | `pending`   |
| `deposit.settled`   | Dr   | `cust`      | `pending`   |
|                     | Cr   | `cust`      | `available` |
|                     | Dr   | `plat:bank` | `available` |
|                     | Cr   | `plat:bank` | `pending`   |

The customer sees the deposit as pending and cannot spend it until the
bank reports it settled.

### Withdrawal (dollars to a bank, or ACUSD to an outside address)

| Journal                      | Side | Account         | Bucket        |
| ---------------------------- | ---- | --------------- | ------------- |
| `withdrawal.locked`          | Dr   | `cust`          | `available`   |
|                              | Cr   | `cust`          | `locked`      |
| `withdrawal.settled` (USD)   | Dr   | `cust`          | `locked`      |
|                              | Cr   | `plat:bank`     | `available`   |
| `withdrawal.settled` (ACUSD) | Dr   | `cust`          | `locked`      |
|                              | Cr   | `plat:external` | `circulation` |

The lock happens in the same transaction as the request, so the amount
cannot be spent twice while screening and the payout run. An ACUSD
withdrawal does not change the supply: the tokens still exist, at an
address the platform does not hold.

### Conversion, dollars to ACUSD (mint)

| Step    | Journal                     | Side | Account            | Asset | Bucket        |
| ------- | --------------------------- | ---- | ------------------ | ----- | ------------- |
| Lock    | `conversion.mint.locked`    | Dr   | `cust`             | USD   | `available`   |
|         |                             | Cr   | `cust`             | USD   | `locked`      |
| Accept  | `conversion.mint.reserved`  | Dr   | `cust`             | USD   | `locked`      |
|         |                             | Cr   | `plat:reserve`     | USD   | `reserved`    |
|         | `conversion.mint.submitted` | Dr   | `plat:circulation` | ACUSD | `pending`     |
|         |                             | Cr   | `cust`             | ACUSD | `due`         |
| Confirm | `conversion.mint.confirmed` | Dr   | `plat:circulation` | ACUSD | `circulation` |
|         |                             | Cr   | `plat:circulation` | ACUSD | `pending`     |
|         |                             | Dr   | `cust`             | ACUSD | `due`         |
|         |                             | Cr   | `cust`             | ACUSD | `available`   |

**Reserve and submit are one step.** When the issuer accepts the mint,
`conversion.mint.reserved` and `conversion.mint.submitted` are posted
together, in one transaction, through `mintAccepted` in
`src/domain/ledger/templates/conversion.ts`. They are never posted
apart:

- Reserved alone takes the dollars out of the customer's `locked` while
  no ACUSD is `due` to them yet. For that moment their balances show
  the money nowhere.
- Submitted alone, before the reserve, puts ACUSD in the supply with no
  dollars behind it.

Together, the dollars stay locked until the ACUSD is due, and the
reserve never backs less than the supply. A mint that fails on chain is
undone the same way, with `mintAccepted.revert`.

### Conversion, ACUSD to dollars (burn)

| Step    | Journal                     | Side | Account            | Asset | Bucket        |
| ------- | --------------------------- | ---- | ------------------ | ----- | ------------- |
| Lock    | `conversion.burn.locked`    | Dr   | `cust`             | ACUSD | `available`   |
|         |                             | Cr   | `cust`             | ACUSD | `locked`      |
| Reserve | `conversion.burn.reserved`  | Dr   | `plat:reserve`     | USD   | `reserved`    |
|         |                             | Cr   | `plat:reserve`     | USD   | `due`         |
| Submit  | `conversion.burn.submitted` | Dr   | `plat:circulation` | ACUSD | `pending`     |
|         |                             | Cr   | `plat:circulation` | ACUSD | `circulation` |
| Confirm | `conversion.burn.confirmed` | Dr   | `cust`             | ACUSD | `locked`      |
|         |                             | Cr   | `plat:circulation` | ACUSD | `pending`     |
|         |                             | Dr   | `plat:reserve`     | USD   | `due`         |
|         |                             | Cr   | `cust`             | USD   | `available`   |

Conversions are priced in whole cents, one to one, so no step rounds.
When no conversion is in flight, the dollars in `plat:reserve` equal the
ACUSD in `plat:circulation`.

The customer's new balance is `due`, not `available`, until the chain
confirms. Nothing is shown as done before it is.

### Trade (buy and sell shares)

| Journal                | Side | Account         | Asset  | Bucket      |
| ---------------------- | ---- | --------------- | ------ | ----------- |
| `trade.buy.locked`     | Dr   | `cust`          | USD    | `available` |
|                        | Cr   | `cust`          | USD    | `locked`    |
| `trade.buy.filled`     | Dr   | `cust`          | USD    | `locked`    |
|                        | Cr   | `plat:clearing` | USD    | `due`       |
|                        | Dr   | `plat:broker`   | shares | `available` |
|                        | Cr   | `cust`          | shares | `available` |
| `trade.buy.released`   | Dr   | `cust`          | USD    | `locked`    |
|                        | Cr   | `cust`          | USD    | `available` |
| `trade.sell.locked`    | Dr   | `cust`          | shares | `available` |
|                        | Cr   | `cust`          | shares | `locked`    |
| `trade.sell.filled`    | Dr   | `cust`          | shares | `locked`    |
|                        | Cr   | `plat:broker`   | shares | `available` |
|                        | Dr   | `plat:clearing` | USD    | `due`       |
|                        | Cr   | `cust`          | USD    | `available` |
| `trade.sell.released`  | Dr   | `cust`          | shares | `locked`    |
|                        | Cr   | `cust`          | shares | `available` |
| `trade.settled` (buy)  | Dr   | `plat:clearing` | USD    | `due`       |
|                        | Cr   | `plat:bank`     | USD    | `available` |
| `trade.settled` (sell) | Dr   | `plat:bank`     | USD    | `available` |
|                        | Cr   | `plat:clearing` | USD    | `due`       |

An order locks the most it could spend. Each fill is a journal of its
own, with the fill id as its reference, and `released` frees whatever is
left when the order ends. The rounding rule applies to the order's
running total, not to each fill: a buy rounds up and a sell rounds
down, once for the order. A fill moves what the rounded total grew by,
which can be zero, and then its journal has only the two share legs
(see [the cents of a fill](flows/orders.md#the-cents-of-a-fill)).

`trade.settled` is the broker's cash settlement, with the fill id as its
reference. For a buy the platform pays the broker: clearing is debited
(its owed amount shrinks to zero) and the bank is credited (its cash
shrinks). For a sell the broker pays the platform: the bank is debited
and clearing is credited. The order flow posts it in the same transaction
as the fill, for the fill's cents (a fill of no cents posts nothing). A
real broker settles later in a batch. A real adapter posts `trade.settled`
when the broker's settlement report arrives, and `plat:clearing` holds the
net owed meanwhile. What a customer may send out does not go by this journal
but by the day the broker named with the fill
([money from a sale](limits.md#money-from-a-sale-that-has-not-settled)).

With settlement posted, the bank's cash equals what the platform owes
in dollars: every customer's dollars in every bucket plus the reserve
behind the stablecoin. That is why a withdrawal is always covered by the
bank. `src/server/ledger/flows.integration.test.ts` states it after
every walk.

### Reverts

Every template has a `revert`: the same entries with debit and credit
swapped, under the kind `<kind>.reverted`, linked to the original through
`reverses_journal_id`. A failed flow is undone by reverting the steps it
completed, last one first. For example, a mint that fails on chain after
the issuer accepted it posts:

1. `conversion.mint.submitted.reverted` and
   `conversion.mint.reserved.reverted`, together in one transaction
   (`mintAccepted.revert`)
2. `conversion.mint.locked.reverted`

The original journals stay. The ledger shows both what was attempted and
that it was undone. A journal can be reversed once.

## Invariants

The domain code checks these before it writes, where the error can be
specific. The database checks them again, where they cannot be skipped.

| Rule                                                  | Domain               | Database                                                             |
| ----------------------------------------------------- | -------------------- | -------------------------------------------------------------------- |
| A journal balances for each asset                     | `buildJournal`       | Deferred constraint trigger `ledger_entries_balanced`                |
| A journal has at least two entries                    | `buildJournal`       | Deferred constraint trigger `ledger_journals_has_entries`            |
| An entry amount is above zero                         | `buildJournal`       | `CHECK ledger_entries_amount_check`                                  |
| An account bucket appears once per journal            | `buildJournal`       | `UNIQUE ledger_entries_journal_line_key`                             |
| A customer balance never goes below zero              | `post` (typed error) | `CHECK ledger_balances_customer_not_negative_check`                  |
| A platform balance has a floor of zero, unless exempt | `post` (typed error) | `CHECK ledger_balances_platform_floor_check`                         |
| A customer account cannot be exempt from the floor    |                      | `CHECK ledger_accounts_customer_rules_check`                         |
| A balance row cannot misstate its account's rules     |                      | Foreign key `ledger_balances_account_rules_fk`                       |
| Journals and entries are never changed or deleted     |                      | Triggers `ledger_journals_append_only`, `ledger_entries_append_only` |
| A journal is posted once                              | `uniqHash`           | `UNIQUE` on `uniq_hash` and on `(kind, reference)`                   |
| A journal is reversed at most once                    |                      | `UNIQUE` on `reverses_journal_id`                                    |

The balance checks in the database are plain `CHECK` constraints, so they
hold for a script, a migration or a query typed by hand as much as for
the application.

With the ledger in TigerBeetle there are no balance rows, and the two
floors are flags on its accounts, which it checks for every transfer. The
rows about journals and entries hold there too, for the register that
Postgres keeps.

### What the database does not check

- `TRUNCATE` and schema changes. Row triggers do not fire for them. The
  role the application connects with should not have those privileges in
  production.
- That balances and entries agree. `post` keeps them in step, and
  `health` verifies it.
- Adding a balanced pair of entries to an old journal by hand. The
  append-only triggers stop edits, not additions.
- That a customer never sees less than they are owed while a flow is
  under way. That depends on which journals are posted together, such
  as the two of `mintAccepted`. `src/server/ledger/flows.integration.test.ts`
  walks every flow's journals, revert paths included, and checks it
  after each commit.

## Idempotent posting

A journal carries a `uniqHash`: the SHA-256 of its kind, its reference
and its entries in a canonical order. The memo is not part of it, and
the order the entries were listed in does not change it.

`post(tx, about, ...journals)` takes the journals of one commit point and
the record they are about: a transfer, an order or a conversion. Only
TigerBeetle needs the record
([its turns](ledger-tigerbeetle.md#turns)). In Postgres
(`src/server/ledger/postgres`) this is what a post does:

1. Inserts each journal row with `ON CONFLICT DO NOTHING`.
2. A journal whose hash is stored already is answered with that row and
   `replayed: true`. None of its entries is written and no balance moves
   for it.
3. For the new ones, looks up the accounts, creates any missing balance
   rows at zero and locks every row they touch at once, with
   `SELECT ... FOR UPDATE`, ordered by account, asset and bucket.
4. Takes the journals in the order given, each against the balances the
   ones before it left. It refuses with `InsufficientFundsError` if a
   balance would go below its floor at any of them.
5. Updates each balance once and inserts the entries.

All of it runs inside the caller's transaction, in a savepoint, so when
one journal is refused the others of the call go back with it, nothing
is left behind and the caller can carry on.

Consequences:

- **A retry is safe.** A worker that crashes after posting and runs
  again posts nothing the second time.
- **Two writers resolve to one.** If two transactions post the same
  journal at once, the second waits on the unique index and then
  replays.
- **The same event with other amounts is an error.** `(kind, reference)`
  is unique too, so `deposit.settled` for one transfer cannot be posted
  with a different amount. `post` throws `JournalConflictError`, because
  that is a bug and not a retry.
- **Posts on the same rows queue up.** Each locks its balance rows at
  once and in one fixed order, so they wait for each other instead of
  deadlocking. That holds for a transaction that posts once. One that
  posts twice holds the rows of the first call while it waits for those
  of the second.

The ledger hash is the last of four idempotency layers. See
[ADR 0005](adr/0005-four-layer-idempotency.md).

## One post at each commit point

A commit point is one transaction that takes a record from one state to
the next. A flow collects the journals of the step and posts them with
one call: a fill with its cash settlement and the release of what is
left, or the reverts of everything a failed conversion posted.
`src/server/ledger/commit-points.integration.test.ts` walks the flows
and checks that none posts twice in one transaction. The build of the
demo world is the exception: all its steps are one transaction.

- **A lock is the last write.** A request that sets money aside, for a
  withdrawal, an order or a conversion, writes the record, its first
  transition, the audit row and the outbox event first, and posts the
  lock last (`postNew`), all in one savepoint. Nothing in it can fail
  after the lock, and a refused lock takes the rest back. The route then
  stores its answer in the same transaction, so a failure there takes back
  all of it, the lock too.
- **A retry is about the same record.** A journal is a replay only under
  the same reference. The id of a fill is made from its order and the
  broker's id for it, and the id of a withdrawal, a deposit, an order or
  a conversion from the customer and the idempotency key
  (`src/server/db/record-id.ts`). So a run that was lost before its
  commit and the run after it post under the same reference. The amount
  can differ in one case: the lock of a market buy, which takes a fresh
  price each time. In Postgres the lost run leaves nothing to collide
  with. In TigerBeetle it can have left its lock, and then the key of the
  request is spent.
- **A decision that moves nothing is posted too,** with no journals. In
  Postgres that does nothing. In TigerBeetle it keeps a lost run that
  decided something else from landing later.
- **Every reference is a UUID**: the id of the record, or a made-up one
  where there is no record, as for `pnpm persona:fund`.

## What a chart is read from

What a customer has in all, now and over time, is worked out when it is
asked for ([`src/server/portfolio`](../src/server/portfolio),
[`src/domain/portfolio`](../src/domain/portfolio)). No table keeps a total,
so none can be out of step with the ledger
([ADR 0024](adr/0024-totals-are-worked-out.md)).

- **The total of now** comes from the balances: `available`, `locked` and
  `due` of each asset, at its price of now. Each asset is rounded down to
  the cent before they are added, so the lines on the screen add up to the
  total above them. What is set aside is still the customer's. A `pending`
  deposit does not count: the bank may send it back.
- **The past** is what they have now, with every change since then taken
  back, at the prices of that moment. The changes are read from
  `ledger_entries`. A move between two buckets that both count is no change.
- **So the line ends at the total beside it,** and agrees with the movements
  under it.

**A change has the date of its record** and not `posted_at`: when the
transfer settled or came back, when the broker filled the order, when the
conversion was confirmed. That is the app's clock, as for
[the bank's side](reconciliation.md). A fill the app heard of a minute late
stands where the broker made it. `posted_at` is for a journal without a
record. Other clocks do not break the order of things: no change is later than
now, and no fill is before its order.

**Money in and money out** are the changes from every journal but those of
trades and conversions, which only turn one thing somebody has into another.
So a new kind counts as money from outside until somebody says otherwise, and
never as a gain. What is left of the difference between the first point and the last is what the
prices did, and it is zero to the cent for an account without shares.

**What the shares somebody holds have cost** is worked out in the same way,
from the fills of their orders (`costOf`). It is the average cost. A buy adds
the cents it moved, a sale takes its part out at the average, and a position
that went to zero starts again. So a sale never changes the average of what is
left, and the gain beside a share is its value less what was paid for it. It
is rounded once, at the end. Only the fills since the position was last zero
count, and 10,000 of them take tens of milliseconds. It is there to look at
and not for a tax return, which may count lot by lot.

Each chart reads all entries of one customer, through the index on the
account. `portfolio.integration.test.ts` there looks at the plan of Postgres
for an account with 10,000 of them, among ten others of that size. The test
of the route goes through four weeks of one customer: every flow, each
total counted by hand, and every point against the balance of that moment.

With the ledger in TigerBeetle the balances are there, and the entries are
still read here. What happens when one is ahead:
[what a chart shows meanwhile](ledger-tigerbeetle.md#what-a-chart-shows-meanwhile).

## The order of locks

Two transactions that take the same two locks in another order wait for each
other for ever, until Postgres ends one of them. So everything takes them in
one order, and leaves out what it does not need:

1. **The record**: a transfer, a hold, an order, a conversion. A Travel Rule
   record goes with its transfer. Whoever changes one holds the transfer, so
   its own row can come at any point after that.
2. **The customer's row.** These take it:
   - whatever a customer asks for that moves money, and a new address
     (`requireCapability`);
   - each hand-over to a provider, until the provider has answered
     (`holdStanding`);
   - whoever adds up what the customer moved, or changes what that comes to:
     a deposit that settles or comes back, a sale that fills, staff who let
     money go or change a level (`lockCustomerMoney`);
   - a freeze, and letting the account go on (`lockCustomer`);
   - each step by which somebody gets back into the account (`lockPerson`). It
     takes the person's row right after it.

   What lets somebody in comes after both: the sessions, a sign-in that waits
   for its code, the authenticator app and the backup codes.

3. **A request for a second person.**
4. **The address of a send.** The request for the send takes it, and each step
   that hands something over, so the customer cannot remove it meanwhile. A
   removal takes the address and nothing before it.
5. **The ledger**: the balance rows of a post, sorted by account, asset and
   bucket. With the ledger in TigerBeetle there are none to lock. What a post
   writes here then is about one record, and goes with it.

What belongs to one request alone, its idempotency record and its code,
comes before all of them. `lock-order.integration.test.ts` in
`src/server/customers` runs the flows with every lock written down, and holds
them to this order.

**Everybody who takes the customer's row has it alone**, also who only wants
it to stay as it is. Two that shared it and then both wanted it alone would
each wait for the other. And Postgres lets everybody who shares a row go
before somebody who waits for the whole of it, so a freeze would wait for as
long as new payouts or requests kept coming. In line, it waits for those that
came before it, and for nobody else.

That has a price: **the calls to providers for one customer go one at a
time.** While a bank takes five seconds to answer, the next payout of that
customer waits, and so does what they ask for. A run of background work that
stands in line does nothing else meanwhile, so the other events it has claimed
wait with it.

The row is taken with `FOR NO KEY UPDATE`, so a row of another table that only
points at the customer is written meanwhile. The onboarding of a business
takes it with `FOR UPDATE`, and before the application: it changes the kind of
the customer, and other tables point at that as well.

## Checking the ledger

`health(db)` compares the ledger with its own history and returns three
lists, all empty when it is healthy:

- `assetImbalances`: assets whose entries, over the whole ledger, do not
  sum to zero
- `unbalancedJournals`: journals whose entries do not balance
- `balanceMismatches`: balances that differ from the sum of their entries.
  With the ledger in TigerBeetle these are its own, and one shows here also
  while a lost request waits for its lock to be given back
  ([more](ledger-tigerbeetle.md#balances-and-health))

It reads every entry, so run it from a scheduled job or an ops page.

Whether the ledger agrees with the bank is another question, which
[reconciliation](reconciliation.md) answers from the bank's statements. It
reads the entries in Postgres, with either store.

`createBook()` in `src/domain/ledger/book.ts` is the same model in
memory. The contract of a ledger store (`test/contracts/ledger-store.ts`)
posts a random run of journals to the store and to a book, and requires
the two to agree on every outcome and every balance.

## Choosing the ledger store

Which database holds the balances is chosen once, when the app first
starts, and the choice holds for every flow. In Postgres, the default, a
money move commits together with its record, its state change, and any
audit row and outbox event. In TigerBeetle it does not: the balances are
there, the journals are in a register here, and the two can disagree for a
while. What you get for it is that posts on a busy account do not wait for
its row.

[ADR 0013](adr/0013-ledger-store.md) says how to choose.
[The ledger in TigerBeetle](ledger-tigerbeetle.md) says what you need
before you start on it, how the two databases stay together, and what
happens at each point where they can come apart.
