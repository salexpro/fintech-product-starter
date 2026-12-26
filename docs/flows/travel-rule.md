# The Travel Rule

A send of ACUSD to an outside address waits until it is settled who
sends, who receives and who holds the wallet. The details go to the
provider on the other side before the money does, or a person decides. A
send to a self-hosted wallet goes on by itself below a threshold, or
when the vendor shows that the customer controls it.

This is the flow, and not compliance. The vendor is a mock, some of the
data the rules ask for is not collected ([what is left
out](#what-is-left-out)), and no setting changes that.

- Rules: `src/domain/travel-rule`
- Writes, the handler, the sweeper and the purge: `src/server/travel-rule`
- The gate before the custodian: `src/server/transfers/clear.ts` and
  `onTransferCleared` in `src/server/transfers/handlers.ts`
- Tables: `travel_rule_records` and `travel_rule_parties`
- The vendor: the `travelRule` provider,
  [docs/providers/travel-rule.md](../providers/travel-rule.md)
- Routes: `/api/ops/v1/travel-rule`, and `POST /api/v1/destinations` for
  the questions
- Screens: the address form at `/app/withdraw`, `/ops/travel-rule` and
  `/ops/travel-rule/{transferId}`

Only sends to an address are part of it. The app has no way for ACUSD to
come in, so there is nothing to receive details with. A payout to a bank
has the bank's own messages.

## What the rules say

Read in December 2026, each at the source linked here.

| Source                                                                                                                                                                                                | What it says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Regulation (EU) 2023/1113](https://eur-lex.europa.eu/eli/reg/2023/1113/oj), as published, read at [the Publications Office](http://publications.europa.eu/resource/celex/32023R1113)                 | Article 14(1) and (2): the names of both sides, their ledger addresses and account numbers, and for the originator their address, document number and customer number, or their date and place of birth. 14(4): in advance of the transfer or together with it, and not necessarily attached to it. 14(5): for a self-hosted address, obtain and hold the information, and above EUR 1,000 assess whether the originator owns or controls the address. 14(8): no transfer before full compliance. 25(2): no use for commercial purposes. 26: keep it for five years, then delete the personal data unless national law says otherwise |
| [EBA/GL/2024/11](https://www.eba.europa.eu/sites/default/files/2024-07/6de6e9b9-0ed9-49cd-985d-c0834b5b4356/Travel%20Rule%20Guidelines.pdf)                                                           | 49 and 50 are for the side that receives: treat empty or meaningless information as missing. The app refuses such a name before it sends one. 77 and 78: use technical means to tell whether an address is self-hosted, and ask the customer when they do not say. 81 and 82: whether a transfer amounts to or exceeds EUR 1,000, when it is ordered and in euros. 83: ways to assess control. 89: when the wallet belongs to a third person                                                                                                                                                                                          |
| [31 CFR 1010.410(f)](https://www.govinfo.gov/content/pkg/CFR-2024-title31-vol3/pdf/CFR-2024-title31-vol3-sec1010-410.pdf), 2024 edition                                                               | From $3,000: the sender's name, account number and address, the amount, the date, the recipient's institution, what was received about the recipient, and the sender's institution                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [91 FR 70824](https://www.govinfo.gov/content/pkg/FR-2026-11-09/pdf/2026-22809.pdf)                                                                                                                   | The proposal to lower that amount to $250 for transfers that begin or end outside the United States was withdrawn on November 9, 2026                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [FIN-2019-G001](https://www.fincen.gov/system/files/2019-05/FinCEN%20Guidance%20CVC%20FINAL%20508.pdf)                                                                                                | Transfers of convertible virtual currency may fall within that rule. The information may go in a message of its own, before or at the time of the value                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [IVMS101.2023](https://cdn.prod.website-files.com/648841abc97f28489cc3f2ce/6656e9c60c3029989dcd7431_IVMS101.2023%20interVASP%20data%20model%20standard.pdf), from [interVASP](https://intervasp.org/) | The names and the structure of the message                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Not opened, so nothing here rests on them: the FATF's Recommendation 16
and its guidance, whose site refused the request, the current electronic
edition of the US rule, and the consolidated EU text.

## The questions

A customer answers them once, when they add an address, behind step-up:
who holds the wallet, at which provider, who receives the money, and the
full name of that person when it is not the customer. Every send to the
address copies the answers.

- A provider that is not on the vendor's list can be named only as
  "another provider".
- Someone else who receives is a person. A company that is not the
  customer cannot be named.
- A name that says nothing is refused: empty, one letter over and over,
  "unknown", a title alone (`checkPersonName`).
- An address from before the questions has no answers. A send to it is
  409 `DESTINATION_DETAILS_NEEDED`: remove it and add it again.

## The record

Each send writes a record in the transaction of the request, with the
answers, the thresholds in force and the names. Nothing leaves the app
at that moment.

```mermaid
stateDiagram-v2
    [*] --> recorded: with the send
    recorded --> satisfied: nothing to exchange
    recorded --> sent: the provider has the details
    recorded --> in_review: a person has to look
    sent --> satisfied: the provider accepts
    sent --> declined: the provider declines
    sent --> in_review: no answer in time
    in_review --> satisfied: a person approves
    in_review --> declined: a person rejects
    in_review --> sent: asked again
    in_review --> recorded: asked again
    recorded --> cancelled: the send ended
    sent --> cancelled: the send ended
    in_review --> cancelled: the send ended
```

Meanwhile the transfer is in `exchanging`, between screening and the
payout ([the withdrawal flow](withdrawal.md#the-steps)).

`decideTravelRule` says what a send needs. The first row that fits is the
answer:

| Case                                                  | Answer                           |
| ----------------------------------------------------- | -------------------------------- |
| The address belongs to another provider than was said | Review, `HOLDER_MISMATCH`        |
| At a provider, below the exchange threshold           | Satisfied: the details are held  |
| At a provider on the list                             | The details are sent             |
| At any other provider                                 | Review, `PROVIDER_NOT_REACHABLE` |
| Self-hosted, below the control threshold              | Satisfied: the details are held  |
| Self-hosted, another person's                         | Review, `THIRD_PERSON_WALLET`    |
| Self-hosted, the customer's own, and control is shown | Satisfied                        |
| Self-hosted, the customer's own, and it is not        | Review, `CONTROL_NOT_SHOWN`      |

An amount exactly at a threshold counts as above it.

| Setting                      | Default | What it is                                                         |
| ---------------------------- | ------- | ------------------------------------------------------------------ |
| `TRAVEL_RULE_EXCHANGE_FROM`  | 0       | Whole ACUSD from which details go to a provider                    |
| `TRAVEL_RULE_CONTROL_FROM`   | 1000    | Whole ACUSD from which control of a self-hosted wallet is assessed |
| `TRAVEL_RULE_ANSWER_HOURS`   | 24      | How long a provider has to answer                                  |
| `TRAVEL_RULE_RETENTION_DAYS` | 1827    | How long names are kept                                            |

There is no conversion to euros or dollars. Zero is the stricter reading:
the EU text has no smallest amount for an exchange between providers.

## No way around it

The order is screening, then the Travel Rule, then the payout. Screening
goes first so that no details go to another provider for a transfer the
app may refuse.

- A send leaves `exchanging` for the payout only through `satisfied`, in
  the same transaction.
- `onTransferCleared` is the one place that hands a payout to the
  custodian, and it asks for a satisfied record too. So a payout that a
  person resumes from `parked`, or whose event is requeued, cannot go
  around the exchange. Without the record it is parked with
  `TRAVEL_RULE_NOT_SATISFIED`.
- A send from before the records has none. One that was not cleared yet
  fails with `TRAVEL_RULE_RECORD_MISSING` and the money is given back.
  One already on its way to the custodian is parked, since the custodian
  may have it.
- After the record is satisfied the last checks before a payout still
  run: the address was not removed, and the customer can be paid.
- Both are asked again when the payout is handed over, since a send can
  be parked in between. If the address was removed and the custodian
  cannot have the send, it fails and the money is given back. If an
  earlier try may have reached the custodian, it is parked for a person.

## When it goes wrong

- **The vendor is down.** The outbox tries again. On its last try the
  record goes to a person as `EXCHANGE_UNAVAILABLE`. The transfer is not
  parked, since nothing has reached the custodian.
- **The vendor refuses for good**: `EXCHANGE_FAILED`.
- **No answer** by the deadline: `NO_ANSWER`.
- **The provider declines.** The send fails and the money is given back.
  When the provider has no such customer, the customer is told to check
  the recipient (`RECIPIENT_NOT_CONFIRMED`). For any other reason they
  are told only that the send was not completed. The provider's words
  are not kept: they could name someone.
- **The customer cannot be paid**, or their account was frozen since they
  asked: a person looks, and nothing was sent. They can ask again once the
  customer can be paid, or reject. The payout of a send from before a freeze
  then waits for a decision of its own
  ([freezing an account](account-freeze.md#letting-the-account-go-on)).
- **The customer has no name on record**: a person can only reject. The
  customer sends again once there is a name.
- **The customer removes the address.** The send is stopped, also while
  a person looks at it, and its record is cancelled.

Every message goes out under `travel-rule:<transferId>`, whichever event
or try sends it. Asking again asks about the message the provider has,
and never sends a second one.

## What the customer reads

"Checking the recipient's details", and the transfer stays "Processing".
It reads the same while a provider answers and while a person looks, so
a review is not given away. A send that a person rejects reads as any
other that could not be completed.

## Staff

| Route                                                 | Permission               | Who holds it             |
| ----------------------------------------------------- | ------------------------ | ------------------------ |
| `GET /api/ops/v1/travel-rule`                         | `ops:travel-rule:read`   | reviewer, admin, auditor |
| `GET /api/ops/v1/travel-rule/{transferId}`            | `ops:travel-rule:read`   | reviewer, admin, auditor |
| `POST /api/ops/v1/travel-rule/{transferId}/approve`   | `ops:travel-rule:decide` | reviewer, admin          |
| `POST /api/ops/v1/travel-rule/{transferId}/reject`    | `ops:travel-rule:decide` | reviewer, admin          |
| `POST /api/ops/v1/travel-rule/{transferId}/ask-again` | `ops:travel-rule:decide` | reviewer, admin          |

- **Approve** says how the duty was met, from a list that depends on the
  record: the provider got the details another way, the customer showed
  they control the wallet, or the recipient was verified. There is no
  choice for sending without it. It asks for a fresh code, and from the
  amount of `SECOND_APPROVAL_FROM` on it takes a second person
  ([second-approval.md](second-approval.md)). It is closed
  while the customer has no name, and until the vendor has said something
  of the address, since nothing could be true of it yet.
- **Reject** ends the send and gives the money back.
- **Ask again** hands the record back to background work. It is closed
  where another try would give the same answer.

The gate is in [ops.md](../ops.md#travel-rule-reviews).

## Names, and how long they are kept

The names are in `travel_rule_parties`, and the name of another person
also on the address (`withdrawal_destinations`).

- The audit log, the transitions log, the outbox, the idempotency
  records, the holds, the log lines and the mock's store hold ids and
  codes. A test reads those tables. So the answer to a write leaves the
  names out, and what a vendor says when a call fails is not kept.
- Only a role that decides records reads the names in one. The name of
  another person is also given to the screening provider, and not stored
  with the check.
- When a send ends its names get the day they are deleted,
  `TRAVEL_RULE_RETENTION_DAYS` later: 1827 days, five years. The daily
  clean-up (`src/server/travel-rule/purge.ts`) deletes them then. The
  record stays. The name on an address goes as long after the customer
  removed it.
- The regulation says five years and not from when. The day the send
  ended is this app's choice. So is keeping the names of a send that
  never went out for as long as the others. Ask a lawyer about both.
- They are stored in plain columns ([security.md](../security.md#known-gaps)).

## What is left out

- **The originator's address, document number and date of birth.**
  Onboarding does not collect them, so the message does not meet Article
  14(1)(d) of the EU regulation, or the address the US rule asks for.
  IVMS101 takes a customer number alone, and the regulation does not.
- **The originator's ledger address**, Article 14(1)(b). The custodian
  picks the address a send leaves from, and the app does not know it. The
  message has the customer number as the account.
- **A verified name.** Article 14(6) asks that what is said of the
  originator is checked against a reliable and independent source before
  the transfer. The name of a person is the one they signed up with, and
  the app compares it with no document. It still goes out as `LEGL`, a
  legal name: IVMS101 has a type for a name of an unknown kind, but asks
  for at least one legal name for each person (its constraint C6). A
  business is named by the legal name its review approved.
- **The institution that sends**, 31 CFR 1010.410(f)(1)(vii): its name
  and address, or its number. The message does not say who the app is.
- Proof of control of a wallet, such as a signature or a test transfer.
  The vendor answers for it.
- Several small sends that belong together.
- Conversion to euros or dollars.
- Telling the provider that a send failed later, or its id on the
  network.
- Checks on the provider itself, and reports to an authority.

## Try it

In the demo, take [the tour](../demo.md#the-demo-page): the "Watched
wallet" is an account at Harbor Demo Exchange, which accepts by itself.
Mara Lind's send waits in review at `/ops/travel-rule`.

Locally, start with `DESTINATION_COOL_OFF_HOURS=0`, give Jordan ACUSD
(`pnpm persona:fund jordan 50 ACUSD`) and add an address at
`/app/withdraw`. [Which provider and which address does
what](../providers/travel-rule.md#the-mock) is in the provider's page.
