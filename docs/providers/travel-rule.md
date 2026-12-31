# Travel Rule messages: `travelRule`

The vendor knows which provider holds an address, and carries the names of sender and
recipient to it before ACUSD leaves. The flow is in
[the Travel Rule](../flows/travel-rule.md), the interface in
`src/server/providers/travelRule/port.ts`. The names go out as IVMS101
(`src/domain/travel-rule/ivms101.ts`).

The first step makes up to three calls, and they share one deadline of five seconds.

## The mock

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

## A real adapter

- `accepted` means that the other provider confirmed the recipient, not that the
  message arrived.
- `controlShown: true` needs a proof the vendor holds. Otherwise say `false`, and
  staff look.
- `not_matched` is the only reason for a decline that the app acts on.
- Never put a name in an error, or in a log line of your own.
- The app does not collect everything the rules ask for
  ([what is left out](../flows/travel-rule.md#what-is-left-out)).
