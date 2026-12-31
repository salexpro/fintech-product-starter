# Business checks: `kyb`

One case covers the company and everyone listed with it. The vendor reports, and a
member of staff decides. The flow is in
[business onboarding](../flows/business-onboarding.md), the interface in
`src/server/providers/kyb/port.ts`.

| Finding  | A reviewer can              |
| -------- | --------------------------- |
| `clear`  | Approve                     |
| `refer`  | Approve, with a reason      |
| `failed` | Ask for a change, or reject |

## The mock

It looks names up in a made-up register. Anyone else, the applicant included, is
clear.

| Name                 | Outcome  | Reason                   | What happens                                            |
| -------------------- | -------- | ------------------------ | ------------------------------------------------------- |
| Example Bakery Lda   | `clear`  | None                     | The check finds nothing.                                |
| Example Freight GmbH | `refer`  | `REGISTRY_MISMATCH`      | The check finds a difference with the register.         |
| Example Studio Ltd   | `failed` | `COMPANY_DISSOLVED`      | The check fails: the register says it was dissolved.    |
| Example Outage Inc   | `clear`  | None                     | The provider is down at first, and the app tries again. |
| Marta Sol            | `clear`  | None                     | The check finds nothing.                                |
| Ivo Lund             | `clear`  | None                     | The check finds nothing.                                |
| Otto Lind            | `refer`  | `PEP_MATCH`              | The check says this person may be politically exposed.  |
| Hana Reyes           | `refer`  | `POSSIBLE_LIST_MATCH`    | The check finds a close name on a list.                 |
| Viktor Dane          | `failed` | `IDENTITY_NOT_CONFIRMED` | The check fails: it cannot confirm who this is.         |

## A real adapter

- Return a finding for every `partyId`. A missing person counts as failed.
- When in doubt, `refer`.
- Add the vendor's reasons that staff need to `FINDING_REASONS`, with words. Others
  become `PROVIDER_REJECTED`, and **the vendor's own text is dropped**, unlike with
  identity checks: it can name a person, and these logs cannot be edited.
