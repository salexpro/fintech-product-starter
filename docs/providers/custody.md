# Custody: sends to an address

The `custody` kind holds the platform's ACUSD and sends it to an
address outside the platform when a customer withdraws. How a
withdrawal uses it is in [the withdrawal flow](../flows/withdrawal.md).

- The port: `src/server/providers/custody/port.ts`
- The mock: `src/server/providers/custody/mock.ts`
- The handle: `custodyProvider` in `src/server/providers/custody/index.ts`
- The setting: `CUSTODY_PROVIDER`, `mock` by default

## The port

```ts
interface CustodyPort {
  send(input: CustodySendInput): Promise<{ reference: string }>
  getSend(reference: string, now: Date): Promise<CustodySend>
}
```

- **`send`** hands a send to the network: the amount in minor units of
  ACUSD as a `bigint`, the address, and an idempotency key. The key
  names the transfer and the step, `payout:<transferId>`, never the
  outbox event that makes the call, so a call repeated under any event
  sends nothing twice. The answer is the id of the send on the network.
- **`getSend`** says where a send stands: `pending`, `confirmed`, or
  `failed` with a reason. A confirmed send is final. The reason is
  mapped to a code the app knows before it is stored, as for a bank
  ([rails](rails.md#the-port)): `SEND_FAILED_ON_NETWORK` is kept, and
  anything else becomes `PROVIDER_FAILED` with the custodian's words in
  the `detail` of the move.
- **Failures** are a `ProviderError`. An outage is retryable. A refusal
  that will not change is not, and has the code `PROVIDER_REJECTED`.

## The mock

The mock keeps each send in `mock_provider_records` through
`mockStore('custody')`. Its reference is a made-up network id, `0x` and
64 hexadecimal characters worked out from the key. A send is `pending`
until `MOCK_SETTLE_SECONDS` have passed, and `confirmed` after.

### Magic amounts

The digits are of the amount in minor units, six decimals, so `130000`
is an amount that ends in .13. Any other amount is confirmed after the
delay. Amounts ending in .66 are left to screening.

| Amount ends in | Outcome    | What happens                                                                            |
| -------------- | ---------- | --------------------------------------------------------------------------------------- |
| `130000`       | `failed`   | The send is taken, then fails on the network at the moment it would have been confirmed |
| `150000`       | `rejected` | The custodian refuses the send for good when it is handed over                          |
| `170000`       | `down`     | The custodian is down for every try of the hand-over                                    |

For example, a withdrawal of `25.13` ACUSD fails after the delay and
the tokens are back in the customer's balance, and `25.17` waits until
the app stops trying and parks it.

The table is printed from `custodyOutcomes` in the mock, and a test
fails when the two disagree.

## A real adapter

Add its name to `custody` in `PROVIDER_ADAPTERS`, write it next to the
mock, and keep the promises in
[ADR 0011](../adr/0011-mock-providers-by-default.md). Pass the key
through as the custodian's idempotency key, and call a send `confirmed`
only once it can no longer be undone on the network.
