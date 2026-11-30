import { LoadingSpinner } from '@acme/ui'

/**
 * Shown inside the console's shell while a page of this area loads its
 * data. Kept out of the root for the reason given in the app's loading
 * file: the static pages must not get a spinner as their HTML.
 */
export default function Loading() {
  return (
    <div className="grid min-h-[50dvh] place-items-center text-fg-subtle">
      <LoadingSpinner size="lg" />
    </div>
  )
}
