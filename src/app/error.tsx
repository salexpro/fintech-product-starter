'use client'

import { CircleAlert } from 'lucide-react'
import { useTransition } from 'react'

import { Button, EmptyState } from '@acme/ui'

/**
 * What stands in for the whole page when it, or the frame around it, could
 * not be made. Trying again asks the server for it anew.
 */
export default function RootError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  const [trying, startTrying] = useTransition()
  return (
    <main id="main" className="grid min-h-frame place-items-center px-4">
      <EmptyState
        role="alert"
        icon={<CircleAlert className="text-danger-100" />}
        title={
          // All the page holds, so its title is the page's heading
          <span role="heading" aria-level={1}>
            Something went wrong
          </span>
        }
        description={
          error.digest
            ? `Try again in a moment. If it keeps happening, quote this reference: ${error.digest}`
            : 'Try again in a moment.'
        }
        action={
          <Button loading={trying} onClick={() => startTrying(retry)}>
            Try again
          </Button>
        }
      />
    </main>
  )
}
