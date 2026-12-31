# 0019: The Travel Rule is a step before the payout

Status: accepted

Date: 2026-12-21

## Context

A provider that sends crypto-assets for a customer has to tell the
provider that receives them who sends and who receives, before the
transfer or together with it. For a wallet that no provider holds, it has
to keep the details, and above an amount assess who controls the wallet.
[The flow's page](../flows/travel-rule.md#what-the-rules-say) has the
sources.

A send here goes from the request through screening to the custodian. The
exchange can take a day, can fail in ways a person has to settle, and is
about names, which must not get into the tables that cannot be edited.

## Decision

- **A state of its own, `exchanging`**, between screening and the payout,
  for sends to an address only. Screening goes first, so nothing about
  anyone goes to another provider for a transfer the app may refuse.
- **A record per send with a machine of its own**, keyed by the transfer.
  It says why a send waits, and the transfer says only that it does.
- **The payout asks for the record.** The handler that calls the
  custodian refuses a send without a satisfied one, however it came
  there. The state alone would not hold for a payout resumed from
  `parked`.
- **A review of its own, and not a park or a hold.** A park means the
  money may have moved, and here it cannot have. A hold is about risk.
  The customer keeps reading "Processing".
- **The questions are asked once, with the address**, which is behind
  step-up and a cool-off already.
- **Staff say how the duty was met.** There is no way to send without.
- **Names in one table whose rows can be deleted**, and on the address.
- **Exchange from the first unit by default.** The EU text has no
  smallest amount for it. A setting raises it.

## Alternatives

- **Ask on every send.** Fresher answers, and the same three questions
  each time, to which people learn to click through.
- **A reason for a screening hold.** One queue less. It would tell the
  customer "In review" for a message in transit, and mix two decisions
  that need different proof.
- **Send the message together with the payout.** The rules allow it. An
  answer of "no such customer" would then come after the money left.

## Consequences

- A send to another provider takes longer by the time that provider
  needs to answer.
- An address from before the questions has to be added again, and waits
  out its cool-off again.
- `POST /api/v1/destinations` needs a new field, which breaks a client
  that adds addresses.
- The record keeps the thresholds it was decided under, so a changed
  setting does not rewrite old decisions.
- The mock makes this look finished, and the message lacks data the rules
  ask for. The docs say so where it matters.
