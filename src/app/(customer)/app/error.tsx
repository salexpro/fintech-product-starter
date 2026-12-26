'use client'

import { CircleAlert } from 'lucide-react'
import { useTransition } from 'react'

import { Button, Card, EmptyState } from '@acme/ui'

/**
 * A page of the app that could not be made. The frame around it stays, so
 * there is a way on, and trying again asks the server for the page anew.
 */
export default function PageError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  const [trying, startTrying] = useTransition()
  return (
    <Card>
      <EmptyState
        role="alert"
        className="min-h-80"
        icon={<CircleAlert className="text-danger-100" />}
        title={
          // All the page holds, so its title is the page's heading
          <span role="heading" aria-level={1}>
            This page did not load
          </span>
        }
        description={
          error.digest
            ? `Nothing was changed. Try again in a moment. If it keeps happening, quote this reference: ${error.digest}`
            : 'Nothing was changed. Try again in a moment.'
        }
        action={
          <Button
            variant="outline"
            loading={trying}
            onClick={() => startTrying(retry)}
          >
            Try again
          </Button>
        }
      />
    </Card>
  )
}
