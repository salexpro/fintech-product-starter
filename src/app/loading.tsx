import { LoadingSpinner } from '@acme/ui'

export default function Loading() {
  return (
    <div className="grid min-h-dvh place-items-center text-fg-subtle">
      <LoadingSpinner size="lg" />
    </div>
  )
}
