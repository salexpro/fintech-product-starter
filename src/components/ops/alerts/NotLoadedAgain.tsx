import { formatTime } from '~components/ops/holds/holds-query'

/**
 * Said while the page cannot ask again. Without it, "No alert is open" would
 * go on standing there after the app itself has gone down.
 */
export function NotLoadedAgain({
  query,
}: {
  query: { isError: boolean; data?: unknown; dataUpdatedAt: number }
}) {
  if (!query.isError || !query.data) return null
  const at = formatTime(new Date(query.dataUpdatedAt).toISOString())
  return (
    <p
      role="alert"
      className="rounded-control border border-danger-100 bg-danger-10 px-4 py-3 text-body-sm text-danger-100"
    >
      This could not be loaded again. It shows how things stood on {at}.
    </p>
  )
}
