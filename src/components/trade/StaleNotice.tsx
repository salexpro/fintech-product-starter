/**
 * Said when asking again for something on screen failed and the last
 * answer stays. A failed background refresh never replaces what loaded
 * with an error card (showsLoadError in src/lib/api/polling.ts).
 */
export function StaleNotice({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <p className="text-body-sm text-fg-muted">
      This did not refresh. It shows the last answer.
    </p>
  )
}
