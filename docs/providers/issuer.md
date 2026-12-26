# Issuer

The issuer mints and burns ACUSD, the stablecoin. The app talks to it
through `IssuerPort`, and the mock is the default
(`ISSUER_PROVIDER=mock`).

- The port: `src/server/providers/issuer/port.ts`
- The mock: `src/server/providers/issuer/mock.ts`
- The magic amounts: `src/server/providers/issuer/outcomes.ts`
- The flow that uses it: [docs/flows/conversion.md](../flows/conversion.md)

## The port

| Method   | What it does                                                |
| -------- | ----------------------------------------------------------- |
| `mint`   | Asks to issue ACUSD for dollars. Answers with a reference   |
| `burn`   | Asks to take ACUSD out of circulation for dollars           |
| `status` | Where a mint or a burn stands: pending, confirmed or failed |
| `find`   | The request made under a key, or null when there is none    |

The amount is the dollar amount in cents for both, as a bigint. ACUSD
has six decimals, so the same value in ACUSD is exact. A call that is
made again under the same key does nothing and answers with the first
request.

A refusal that will not change is a `ProviderError` that is not
retryable, with a code such as `ISSUER_REJECTED`. The conversion then
fails and its lock is undone. An outage is retryable, and the money
stays locked while the outbox tries again.

`find` is asked when an account was frozen and an earlier call got no answer
([freezing an account](../flows/account-freeze.md)). A null gives the
customer's money back. So an adapter answers null only when it is sure that a
call on its way will make nothing either, and otherwise throws a retryable
error.

## The mock

The mock keeps what it was asked in `mock_provider_records`. A request
is pending until `MOCK_SETTLE_SECONDS` have passed since it was made,
20 by default, and then confirmed. It keeps no state beyond the
request: asked twice at the same moment, it answers the same.

### Magic amounts

The digits are of the dollar amount in cents, for a mint and for a
burn: `13` is an amount that ends in 13 cents, such as 20.13. This
table is printed from `issuerOutcomes`, and a test keeps the two the
same.

| Amount ends in | Outcome        | What happens                                                                                                                             |
| -------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `13`           | `rejected`     | The issuer refuses the request when it is submitted. The conversion fails, and the lock is undone                                        |
| `66`           | `chain_failed` | The issuer accepts the request, and the chain does not confirm it. The conversion fails after it was submitted, and every step is undone |

Any other amount takes the normal path.

## A real adapter

Besides what every adapter owes (see
[ADR 0011](../adr/0011-mock-providers-by-default.md)), an issuer
adapter answers `mint` and `burn` only once the issuer has accepted the
request. The app posts the reserve and the submit steps when the call
returns, so an answer that comes before the issuer has taken the
request would show the customer ACUSD that may never exist.
