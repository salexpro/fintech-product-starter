import { Button, Card, CardTitle } from '@acme/ui'
import { errorMessage } from '~lib/api/errors'

/**
 * For a card that is only there when it has something to show. Without
 * this, one that did not load would look like one with nothing in it, and
 * a person would think their shares or their orders are gone.
 */
export function FailedCard({
  title,
  query,
}: {
  /** The title the card has when it loads. */
  title: string
  query: { error: unknown; refetch: () => unknown }
}) {
  return (
    <Card padding="none" className="gap-3 p-5 sm:p-6">
      <CardTitle as="h2">{title}</CardTitle>
      <div
        role="alert"
        className="flex items-center justify-between gap-4 text-body-sm text-fg-muted"
      >
        <p>
          This did not load.{' '}
          {errorMessage(query.error, 'Try again in a moment.')}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => void query.refetch()}
        >
          Try again
        </Button>
      </div>
    </Card>
  )
}
