# The Travel Rule

A send of ACUSD to an outside address waits until it is settled who sends, who
receives and who holds the wallet. The details go to the provider on the other
side before the money does, or a reviewer decides.

**This is the flow, and not compliance.** The vendor is a mock, some of the data
the rules ask for is not collected ([what is left out](#what-is-left-out)), and
no setting changes that.

Rules are in `src/domain/travel-rule`, the handler, the sweeper and the purge in
`src/server/travel-rule`, and the vendor is the
[`travelRule` provider](../providers/travel-rule.md). Only sends to an address
are part of it: the app has no way for ACUSD to come in, and a bank payout has
the bank's own messages.

## What the rules say

Read at the source in December 2026.

- [Regulation (EU) 2023/1113](https://eur-lex.europa.eu/eli/reg/2023/1113/oj),
  Article 14. (1) and (2): the names of both sides, their ledger addresses and
  account numbers, and for the originator the address, document number and
  customer number, or date and place of birth. (4): in advance of the transfer
  or together with it. (5): for a self-hosted address, hold the information, and
  above EUR 1,000 assess whether the originator controls it. (8): no transfer
  before full compliance. Article 26: keep it for five years, then delete the
  personal data.
- [EBA/GL/2024/11](https://www.eba.europa.eu/sites/default/files/2024-07/6de6e9b9-0ed9-49cd-985d-c0834b5b4356/Travel%20Rule%20Guidelines.pdf):
  treat meaningless information as missing (49, 50), tell whether an address is
  self-hosted (77, 78) and who controls it (83), and when EUR 1,000 is reached
  (81, 82).
- [31 CFR 1010.410(f)](https://www.govinfo.gov/content/pkg/CFR-2024-title31-vol3/pdf/CFR-2024-title31-vol3-sec1010-410.pdf):
  from $3,000, the sender's name, account number and address, the amount, the
  date, the recipient's institution, what was received about the recipient, and
  the sender's institution. The proposal to lower it to $250 was
  [withdrawn on November 9, 2026](https://www.govinfo.gov/content/pkg/FR-2026-11-09/pdf/2026-22809.pdf).
  [FIN-2019-G001](https://www.fincen.gov/system/files/2019-05/FinCEN%20Guidance%20CVC%20FINAL%20508.pdf)
  says it may apply to virtual currency.
- [IVMS101.2023](https://cdn.prod.website-files.com/648841abc97f28489cc3f2ce/6656e9c60c3029989dcd7431_IVMS101.2023%20interVASP%20data%20model%20standard.pdf)
  has the names and the structure of the message.

Not read: the FATF's Recommendation 16, the current edition of the US rule and
the consolidated EU text.

## The questions

A customer answers them once per address, behind step-up: who holds the wallet,
at which provider, who receives the money, and that person's full name when it
is not the customer. Every send copies the answers.

- A provider off the vendor's list is "another provider".
- A company that is not the customer cannot be named as the recipient.
- A name that says nothing is refused, such as "unknown" or one letter repeated
  (`checkPersonName`).
- A send to an address without answers is 409 `DESTINATION_DETAILS_NEEDED`.
  Remove it and add it again.

## The record

Each send writes a record in the transaction of the request, with the answers,
the names and the thresholds in force. Meanwhile the transfer is in `exchanging`
([the withdrawal](withdrawal.md#the-steps)).

```mermaid
stateDiagram-v2
    [*] --> recorded: with the send
    recorded --> satisfied: nothing to exchange
    recorded --> sent: the provider has the details
    recorded --> in_review: a reviewer has to look
    sent --> satisfied: the provider accepts
    sent --> declined: the provider declines
    sent --> in_review: no answer in time
    in_review --> satisfied: approved
    in_review --> declined: rejected
    in_review --> sent: asked again
    in_review --> recorded: asked again
    recorded --> cancelled: the send ended
    sent --> cancelled: the send ended
    in_review --> cancelled: the send ended
```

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

| Setting                      | Default | What it is                                                         |
| ---------------------------- | ------- | ------------------------------------------------------------------ |
| `TRAVEL_RULE_EXCHANGE_FROM`  | 0       | Whole ACUSD from which details go to a provider                    |
| `TRAVEL_RULE_CONTROL_FROM`   | 1000    | Whole ACUSD from which control of a self-hosted wallet is assessed |
| `TRAVEL_RULE_ANSWER_HOURS`   | 24      | How long a provider has to answer                                  |
| `TRAVEL_RULE_RETENTION_DAYS` | 1827    | How long names are kept                                            |

An amount at a threshold counts as above it. Nothing is converted to euros or
dollars.

## No way around it

The order is screening, the Travel Rule, the payout, so no details leave for a
transfer the app may refuse. `onTransferCleared` is the one place that hands a
send to the custodian, and it asks for a satisfied record as well. A payout that
is resumed from a park or whose event is requeued is therefore checked too, and
parked with `TRAVEL_RULE_NOT_SATISFIED` without one. The address and the
customer are checked again there, since both can change while a send waits.

## When it goes wrong

| What                        | Result                                                              |
| --------------------------- | ------------------------------------------------------------------- |
| The vendor stays down       | Review, `EXCHANGE_UNAVAILABLE`, after the outbox's last try         |
| The vendor refuses for good | Review, `EXCHANGE_FAILED`                                           |
| No answer by the deadline   | Review, `NO_ANSWER`                                                 |
| The provider declines       | The send fails and the money is given back                          |
| The customer cannot be paid | Review, and nothing was sent. Ask again once they can be, or reject |
| The customer has no name    | Review, and it can only be rejected                                 |
| The address is removed      | The send stops and the record is cancelled                          |

When the provider has no such customer, ours is told to check the recipient
(`RECIPIENT_NOT_CONFIRMED`). For any other reason they read only that the send
was not completed. After a freeze, the payout still waits for
[a decision of its own](account-freeze.md#unfreezing).

Every message goes out under `travel-rule:<transferId>`. Asking again asks about
the message the provider has, and never sends a second one.

## What the customer reads

"Checking the recipient's details", and the transfer stays "Processing". It
reads the same while a provider answers and while a reviewer looks, so a review
is not given away.

## Staff

Reviewers and admins decide records at `/ops/travel-rule`
(`ops:travel-rule:decide`), and an auditor reads them
([the console](../ops.md#travel-rule-reviews)).

Approving says how the duty was met: the provider got the details another way,
the customer showed control of the wallet, or the recipient was verified. There
is no choice for sending without it. It takes a fresh code, and from
`SECOND_APPROVAL_FROM` on [a second approval](second-approval.md). Rejecting
gives the money back, and asking again hands the record back to background work.

## Names, and how long they are kept

Names are in `travel_rule_parties`, and another person's name also on the
address (`withdrawal_destinations`). The audit log, the transitions, the outbox,
the log lines and the holds have ids and codes only, and a test reads those
tables. Only a role that decides records reads the names, on the record, on a hold
and on the request to release it. The answer of a write leaves them out, because
it is stored for a replay. Another person's name also goes to the screening
provider.

They are deleted `TRAVEL_RULE_RETENTION_DAYS` after the send ended, five years,
and the name on an address as long after its removal. The regulation does not
say from when the five years count, and the app keeps the names of a send that
never went out for as long. Ask a lawyer about both. The columns are plain text
([known gaps](../security.md#known-gaps)).

## What is left out

- **The originator's address, document number and date of birth.** Onboarding
  does not collect them, so the message does not meet Article 14(1)(d), or the
  address the US rule asks for.
- **The originator's ledger address,** Article 14(1)(b). The custodian picks it.
  The message has the customer number as the account.
- **A verified name.** Article 14(6) wants it checked against an independent
  source. A person's name is the one they signed up with, and it still goes out
  as `LEGL`, a legal name, since IVMS101 requires one.
- **The institution that sends,** 31 CFR 1010.410(f)(1)(vii). The message does
  not say who the app is.
- Proof of control of a wallet. The vendor answers for it.
- Several small sends that belong together.
- Telling the provider that a send failed later, or its id on the network.
- Checks on the provider itself, and reports to an authority.

## Trying it

In the demo, Mara Lind's send waits in review at `/ops/travel-rule`. Locally,
start with `DESTINATION_COOL_OFF_HOURS=0`, run
`pnpm persona:fund jordan 50 ACUSD` and add an address at `/app/withdraw`.
[Which address does what](../providers/travel-rule.md#the-mock).
