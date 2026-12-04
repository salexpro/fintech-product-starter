'use client'

import { CircleAlert } from 'lucide-react'

import { Button, EmptyState } from '@acme/ui'

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <main className="grid min-h-frame place-items-center px-4">
      <EmptyState
        role="alert"
        icon={<CircleAlert className="text-danger-100" />}
        title="Something went wrong"
        description={
          error.digest
            ? `Try again in a moment. If it keeps happening, quote this reference: ${error.digest}`
            : 'Try again in a moment.'
        }
        action={<Button onClick={reset}>Try again</Button>}
      />
    </main>
  )
}
