/**
 * The outcomes a visitor can pick in the sandbox identity check.
 *
 * With the mock provider, the provider's own check is a page inside
 * the app, and it does not look at anyone's documents. It asks the
 * visitor which outcome to play instead, so every path of the flow can
 * be seen without a real identity. The list is here, in the pure
 * layer, because the mock adapter, the API contract and the page all
 * read it. See docs/providers/kyc.md.
 */
export const SANDBOX_CHECK_OUTCOMES = [
  {
    outcome: 'approve',
    label: 'Approve',
    description:
      'The check passes and the customer is verified. One who says they are politically exposed goes to a reviewer first.',
  },
  {
    outcome: 'request_info',
    label: 'Ask for one more thing',
    description:
      'The check asks one more question. The customer answers it and sends the application again.',
  },
  {
    outcome: 'refer',
    label: 'Send to a reviewer',
    description:
      'The check cannot decide. A member of staff approves or rejects it by hand.',
  },
  {
    outcome: 'decline_retry',
    label: 'Decline, with another try',
    description:
      'The check fails for a reason the customer can fix, and a new application may follow.',
  },
  {
    outcome: 'decline_final',
    label: 'Decline for good',
    description: 'The check fails, and no new application is taken.',
  },
  {
    outcome: 'expire',
    label: 'Let it expire',
    description:
      'The check is never finished and runs out of time. A new application may follow.',
  },
] as const

export type SandboxCheckOutcome =
  (typeof SANDBOX_CHECK_OUTCOMES)[number]['outcome']

export const SANDBOX_CHECK_OUTCOME_CODES = SANDBOX_CHECK_OUTCOMES.map(
  (entry) => entry.outcome
) as [SandboxCheckOutcome, ...SandboxCheckOutcome[]]

export function isSandboxCheckOutcome(
  value: unknown
): value is SandboxCheckOutcome {
  return (
    typeof value === 'string' &&
    (SANDBOX_CHECK_OUTCOME_CODES as readonly string[]).includes(value)
  )
}

/** The table of outcomes as Markdown, for the provider's docs. */
export function sandboxOutcomesMarkdown(): string {
  return [
    '| Pick | Outcome | What happens |',
    '| --- | --- | --- |',
    ...SANDBOX_CHECK_OUTCOMES.map(
      ({ outcome, label, description }) =>
        `| ${label} | \`${outcome}\` | ${description} |`
    ),
  ].join('\n')
}
