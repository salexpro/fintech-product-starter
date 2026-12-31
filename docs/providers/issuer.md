# Mint and burn: `issuer`

Turns dollars into ACUSD and back, for [conversions](../flows/conversion.md). Both
take the amount in cents, so nothing rounds. The interface is
`src/server/providers/issuer/port.ts`.

## The mock

### Magic amounts

| Amount ends in | Outcome        | What happens                                                                                                                             |
| -------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `13`           | `rejected`     | The issuer refuses the request when it is submitted. The conversion fails, and the lock is undone                                        |
| `66`           | `chain_failed` | The issuer accepts the request, and the chain does not confirm it. The conversion fails after it was submitted, and every step is undone |

## A real adapter

- Answer `mint` and `burn` only once the issuer has accepted the request. The app
  books the reserve when the call returns, and would show ACUSD that may never exist.
- **`find` answering null gives the customer's money back.** The app asks it after a
  freeze, when an earlier call got no answer. Answer null only when you are sure that
  no request is still on its way, and throw a retryable error otherwise.
