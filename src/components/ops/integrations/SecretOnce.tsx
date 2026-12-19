'use client'

import { CopyableField } from '@acme/ui'

/**
 * A new secret, shown once. It is held in the state of the page that
 * shows it and passed here: not in the URL, not in storage, and not in
 * any query. A form that makes a key or an endpoint keeps the answer in
 * its own state only, and a rotation drops its answer from React
 * Query's mutation cache once it is taken (answerHoldsSecret in
 * OpsAction). Leaving the page loses it, and the server keeps no copy.
 */
export function SecretOnce({
  label,
  secret,
  example,
}: {
  label: string
  /** Null when the request was answered again and the secret is gone. */
  secret: string | null
  /** A line that shows how the secret is used, with it in place. */
  example?: string
}) {
  if (secret === null) {
    return (
      <p className="rounded-control border border-border-strong bg-surface-muted px-4 py-3 text-body-sm text-fg">
        This was done, but its secret is shown only once and this answer came
        back without it. Rotate the secret to get a new one.
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-3 rounded-control border border-warning-100 bg-warning-10 p-4">
      <CopyableField
        label={label}
        value={secret}
        mono
        hint="Copy it now. It is not shown again, and the app keeps no copy it could show."
      />
      {example && (
        <pre className="overflow-x-auto rounded-control bg-surface p-3 text-caption">
          <code>{example}</code>
        </pre>
      )}
    </div>
  )
}
