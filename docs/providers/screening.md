# Screening

Sanctions and risk screening of a withdrawal, before the money leaves. What becomes
of a hold is in [the screening holds flow](../flows/screening-holds.md), the
interface in `src/server/providers/screening/port.ts`.

The answer is `clear`, or `review` with a reason, which opens a hold. A house rule
such as the review limit adds a reason to hold. It never replaces screening. A
transfer is screened once: after a hold, the reviewer's decision is the answer.

## Errors

A withdrawal never goes out unscreened because the vendor was down.

- **Retryable** (an outage, a timeout, anything unknown): the outbox tries again.
- **Final** (a request the vendor will never accept): a hold opens with
  `SCREENING_CHECK_FAILED`.

## The mock

It clears everything but these. The accounts and addresses are made up.

| What the movement has                                    | Answer   | Reason on the hold               |
| -------------------------------------------------------- | -------- | -------------------------------- |
| An amount whose minor units end in `66`                  | `review` | `SCREENING_PROVIDER_REVIEW`      |
| A six-decimal amount whose minor units end in `660000`   | `review` | `SCREENING_PROVIDER_REVIEW`      |
| The bank account `9900000001`                            | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| The bank account `9900000002`                            | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| The address `0xbad0000000000000000000000000000000000001` | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| The address `0xbad0000000000000000000000000000000000002` | `review` | `SCREENING_COUNTERPARTY_WATCHED` |

So withdraw 250.66 USD or 25.66 ACUSD to see a hold, or more than the review limit in
`src/domain/compliance/rules.ts`.

## A real adapter

- Map the vendor's categories to the two reasons above. An unknown reason is held as
  `SCREENING_PROVIDER_REVIEW`, with the vendor's words kept for staff.
- Put what a reviewer needs in `details`: the list, the matched entry, the score. No
  credentials. The app removes the recipient's name.
- Hand `request.signal` to the HTTP call, so it stops at the deadline.
- A bank withdrawal is screened by account number. The demo makes one up
  (`src/server/transfers/funding-accounts.ts`). Replace it with the number or token
  from your rails vendor, or screening checks nothing real.
