import { LoadingSpinner } from '@acme/ui'

/**
 * Shown inside the app's shell while a page of this area loads its data.
 *
 * It lives here and not at the root on purpose. A loading file wraps
 * every page below it in a Suspense boundary, and Next.js prerenders the
 * fallback as the static shell of those pages. At the root that put a
 * spinner in the HTML of the landing page, with the content hidden until
 * a script swapped it in.
 */
export default function Loading() {
  return (
    <div className="grid min-h-[50dvh] place-items-center text-fg-subtle">
      <LoadingSpinner size="lg" />
    </div>
  )
}
