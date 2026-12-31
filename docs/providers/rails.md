# Bank transfers: `rails`

Pulls deposits from a linked bank account and pays withdrawals out to one:
[deposit](../flows/deposit.md), [withdrawal](../flows/withdrawal.md).

## The port

`src/server/providers/rails/port.ts`: submit a deposit, submit a payout, ask for the
status.

- **`settled` is not final.** A bank can take a deposit back weeks later, so the app
  keeps asking for `BANK_RETURN_WINDOW_HOURS`: 60 days, and one hour with the mock
  ([the return window](../flows/deposit.md#the-return-window)).
- **The bank's reason is never stored as it comes.** A return code such as `R01-NSF`
  would fail the check on the reason column, and the return would never be booked.
  `reasonFromProvider` stores `RETURNED_BY_BANK` or `PROVIDER_FAILED`, with the
  bank's words beside it for staff.

## The mock

### Magic amounts

The cents of a deposit or a payout pick the case. Any other amount settles.

| Amount ends in | Outcome         | What happens                                                                      |
| -------------- | --------------- | --------------------------------------------------------------------------------- |
| `13`           | `returned`      | The bank sends the transfer back at the moment it would have settled              |
| `14`           | `returned_late` | The transfer settles, and the bank sends it back some time after                  |
| `15`           | `rejected`      | The provider refuses the transfer for good when it is handed over                 |
| `16`           | `down_twice`    | The provider is down for the first two tries of the hand-over and takes the third |
| `17`           | `down`          | The provider is down for every try of the hand-over                               |

`66` belongs to [screening](screening.md#the-mock), and `18`, `19`, `21`, `22` and
`23` go wrong only on [the bank's statement](statements.md#magic-amounts).

## A real adapter

- Report a return after settlement as `returned`, for the whole window. An adapter
  that stops at `settled` leaves the customer with money the bank took back.
- Give the bank our transfer id with each payment. It comes back on the statement,
  and [reconciliation](../reconciliation.md) matches by it.
