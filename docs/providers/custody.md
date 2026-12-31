# Sends on chain: `custody`

Holds the platform's ACUSD and sends it to an address when a customer
[withdraws](../flows/withdrawal.md). The interface is
`src/server/providers/custody/port.ts`.

## The mock

### Magic amounts

| Amount ends in | Outcome    | What happens                                                                            |
| -------------- | ---------- | --------------------------------------------------------------------------------------- |
| `130000`       | `failed`   | The send is taken, then fails on the network at the moment it would have been confirmed |
| `150000`       | `rejected` | The custodian refuses the send for good when it is handed over                          |
| `170000`       | `down`     | The custodian is down for every try of the hand-over                                    |

ACUSD has six decimals, so `130000` is an amount such as 25.13.

## A real adapter

- Say `confirmed` only when the network can no longer undo the send. Unlike a bank
  transfer, it is not watched afterwards.
- Say `failed` only when the tokens did not leave and never will. The customer gets
  them back at once.
