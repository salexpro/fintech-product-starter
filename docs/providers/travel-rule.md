# Travel Rule messages: the `travelRule` provider

Before ACUSD goes to an address at another provider, that provider is
told who sends and who receives. A vendor does two things for it: it
knows which provider holds an address, and it carries the message.

The flow around it is in
[docs/flows/travel-rule.md](../flows/travel-rule.md). How a kind of
provider is wired is in [the providers guide](README.md).

- The port: `src/server/providers/travelRule/port.ts`
- The mock: `src/server/providers/travelRule/mock.ts`
- The setting: `TRAVEL_RULE_PROVIDER`, `mock` by default

## The port

```ts
interface TravelRulePort {
  counterparties(): Promise<Counterparty[]>
  assessAddress(input: AssessAddressInput): Promise<AddressAssessment>
  send(input: SendExchangeInput): Promise<{ reference: string }>
  getExchange(reference: string, now: Date): Promise<ExchangeResult>
}
```

- **`counterparties`** lists the providers the vendor can reach, by id
  and name. The address form shows them. When it fails, the list of
  addresses still loads, and only a named provider is refused (503).
- **`assessAddress`** says which provider an address belongs to, when it
  is known, and whether the customer was shown to control it. It is
  given the app's id of the customer, and no name.
- **`send`** sends the message under `travel-rule:<transferId>`, the same
  key on every try. The message is `toIvms101`
  (`src/domain/travel-rule/ivms101.ts`) and the send itself: the asset,
  the amount, the address and when it was asked for.
- **`getExchange`** answers `pending`, `accepted`, or `declined` with a
  reason. `not_matched` is the one reason the app acts on.
- **Failures** are a `ProviderError`. The app keeps its code and drops
  its words (`src/server/travel-rule/vendor.ts`).

The calls are made in the handler of an outbox event, with the transfer
locked. The first step makes up to three, and they share five seconds:
past that the step counts as a timeout and is tried again. `counterparties` is also called in the
two routes of the address list.

## The mock

It keeps each exchange in `mock_provider_records`: the provider, the
outcome and when it was sent. Never the message.

| Provider             | What it does                                    |
| -------------------- | ----------------------------------------------- |
| Harbor Demo Exchange | Accepts once `MOCK_SETTLE_SECONDS` have passed  |
| Quarry Demo Custody  | Declines after the same delay: no such customer |
| Lantern Demo Pay     | Takes the message and never answers             |
| Sable Demo Bank      | Is down for every try                           |

| Address ends in | What the mock says                                          |
| --------------- | ----------------------------------------------------------- |
| `e1`            | Belongs to Harbor Demo Exchange, whatever the customer says |
| `00`            | Nothing shows that the customer controls it                 |

The tables are printed by `mockTravelRuleMarkdown()`, and a test fails
when they fall behind.

## A real adapter

Add the name to `travelRule` in `PROVIDER_ADAPTERS`, write the adapter
next to the mock and add its factory to the `defineProvider` call, as in
[the providers guide](README.md#adding-a-real-adapter).

- Pass the key on as the vendor's idempotency key. A vendor without one
  can be asked first whether it has a message for the transfer.
- Answer `accepted` only when the other provider has confirmed the
  recipient, and not when it only got the message.
- Answer `controlShown: true` only for a proof the vendor holds. When in
  doubt, `false`: a person then looks.
- Never put a name in an error.
- What the vendor holds is personal data on its side too.
- Fill in what the rules ask for and the app does not have
  ([what is left out](../flows/travel-rule.md#what-is-left-out)).
