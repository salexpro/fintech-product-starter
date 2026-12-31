# Conversion: dollars and ACUSD

A customer turns dollars into ACUSD (`mint`) or ACUSD into dollars (`burn`), one
to one and in whole cents, from $1.00 to $100,000.00. ACUSD has six decimals, so
no step rounds.

Rules are in `src/domain/conversions`, the server side in
`src/server/conversions`, and the vendor is
[the issuer](../providers/issuer.md).

## The ledger: four steps, three states

| When                             | Posted                                           | State       |
| -------------------------------- | ------------------------------------------------ | ----------- |
| The request                      | lock                                             | `locked`    |
| The issuer accepts it            | reserve and submit, at once                      | `submitted` |
| The chain confirms it            | confirm                                          | `confirmed` |
| The issuer refuses it            | lock reverted                                    | `failed`    |
| The chain fails after acceptance | submit, reserve and lock reverted, in that order | `failed`    |

**Reserve and submit are never posted apart.** Between them the customer's
dollars are no longer locked and no ACUSD is due yet, so the money would show
nowhere in their balances. Take the two from `mintAccepted` in
`src/domain/ledger/templates/conversion.ts`, and undo them with
`mintAccepted.revert`. A burn has no such gap and follows the same rule.

So what a customer sees is never less than they are owed. The integration tests
check that after every commit, and that the dollars in `plat:reserve` equal the
ACUSD in `plat:circulation` when nothing is in flight.

## The flow

`conversion.created` calls the issuer under `mint:<id>` or `burn:<id>`. The
`conversions.poll` sweeper then asks until the chain has answered.

- **Once the issuer has the request, this side never gives up on it by itself.**
  Polls stop a day after the issuer took it (`polling_since`), and the
  conversion counts as `stuck`.
- **If `conversion.created` dies, the conversion stays `locked`** and no sweeper
  looks at it, since nothing is due before the issuer has the request. The dead
  event is what on-call sees. Requeue it
  ([the runbook](../runbooks/stuck-background-work.md)).
- **A frozen account's conversion does not go out.** It fails with
  `ACCOUNT_PAUSED`. If an earlier try got no answer, the issuer is asked whether
  it has the request (`find`), and one it has finishes and stays in the account
  ([freezing an account](account-freeze.md)).
- **An unknown reason from the issuer** is stored as `ISSUER_REJECTED` or
  `CHAIN_FAILED`, with its words in the move's detail.

A replay after the conversion failed answers 409 `IDEMPOTENCY_RESOURCE_CLOSED`.

An admin restarts the polling with **Ask the issuer again** at
`/ops/conversions`, once the cause is fixed. It moves no money and takes no
code. The count of attempts goes on, because a poll under a key used before
would append nothing.

## Trying it

`pnpm persona:fund jordan 500`, then convert at `/app/convert` as Jordan Lee. It
takes about 20 seconds. An amount that ends in 13 cents is refused by the
issuer, and one that ends in 66 fails on chain after it was accepted. Both give
everything back.

From server code, call `requestConversion` from `~server/conversions` inside
`withTx`. It throws `ConversionRefusedError` when there is not enough to
convert.
