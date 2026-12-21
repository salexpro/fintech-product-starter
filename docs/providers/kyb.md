# Business checks: the `kyb` provider

Before a business can move money, someone looks at the company and at
the people behind it. A provider of business checks looks the company up
in a register, confirms who the people are and screens the names. It
reports, and a member of staff decides.

The flow around it is in
[docs/flows/business-onboarding.md](../flows/business-onboarding.md).
How a kind of provider is wired is in [the providers guide](README.md).

- The port: `src/server/providers/kyb/port.ts`
- The mock: `src/server/providers/kyb/mock.ts`
- The setting: `KYB_PROVIDER`, `mock` by default

## The port

```ts
export interface KybPort {
  openCase(input: KybCaseInput): Promise<{ reference: string }>
  getCase(reference: string, now: Date): Promise<KybCaseResult>
}
```

**`openCase`** opens one case for the company and everyone listed with
it. A second call with the same `key` opens nothing new and returns the
first case. The key names the application and the sending,
`kyb-case:<applicationId>:<submission>`.

**`getCase`** answers `pending`, or `done` with a finding for the
company and one for each person, under the `partyId` the app gave them:

| `outcome` | Meaning              | What a reviewer can do      |
| --------- | -------------------- | --------------------------- |
| `clear`   | Nothing was found    | Approve                     |
| `refer`   | A person has to look | Approve, with a reason      |
| `failed`  | It did not pass      | Ask for a change, or reject |

Someone the answer leaves out counts as failed (`NOT_IN_ANSWER`).

Only outbox handlers call it (`src/server/business/checks.ts`). A failure
worth another try is thrown and retried. A final one closes the
application as `expired`, and the applicant may start again.

A reason the product knows (`FINDING_REASONS`) is stored as it is, and
any other as `PROVIDER_REJECTED`. Unlike with identity checks, the
provider's own words are not kept: they could name someone, and the
moves of an application must not.

## The mock

It looks the company and the people up in a made-up register,
`src/domain/business/sandbox.ts`, and reports what it says. Anyone who is
not in it, such as the applicant, is clear. The answer is ready
`MOCK_SETTLE_SECONDS` after the case was opened. It keeps ids and
findings in `mock_provider_records`, and no name.

| Name                 | Outcome  | Reason                   | What happens                                            |
| -------------------- | -------- | ------------------------ | ------------------------------------------------------- |
| Example Bakery Lda   | `clear`  | None                     | The check finds nothing.                                |
| Example Freight GmbH | `refer`  | `REGISTRY_MISMATCH`      | The check finds a difference with the register.         |
| Example Studio Ltd   | `failed` | `COMPANY_DISSOLVED`      | The check fails: the register says it was dissolved.    |
| Example Outage Inc   | `clear`  | None                     | The provider is down at first, and the app tries again. |
| Marta Sol            | `clear`  | None                     | The check finds nothing.                                |
| Ivo Lund             | `clear`  | None                     | The check finds nothing.                                |
| Otto Lind            | `refer`  | `PEP_MATCH`              | The check says he may be politically exposed.           |
| Hana Reyes           | `refer`  | `POSSIBLE_LIST_MATCH`    | The check finds a name close to hers on a list.         |
| Viktor Dane          | `failed` | `IDENTITY_NOT_CONFIRMED` | The check fails: it cannot confirm who he is.           |

The table is printed by `sandboxRegisterMarkdown()`.

Example Outage Inc takes the case and loses the answer, as in an outage.
The outbox tries again under the same key and gets the same case.

## A real adapter

Add the name to `kyb` in `PROVIDER_ADAPTERS`, write the adapter next to
the mock and add its factory to the `defineProvider` call, as in
[the providers guide](README.md#adding-a-real-adapter).

- Map every result to the three outcomes. When in doubt, `refer`.
- Return a finding for every `partyId`.
- Add the provider's reasons that matter to staff to `FINDING_REASONS`,
  with words for each.
- What the provider holds about people is personal data, on its side
  too. Store the reference and the findings.
