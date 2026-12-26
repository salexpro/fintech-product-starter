/**
 * The first thing the Tab key reaches on every page: a link past the
 * header to the page's own content. It is hidden until it has the
 * focus. The root layout renders it ahead of the demo banner, whose
 * own link would otherwise come before it.
 *
 * It leads to the element with the id "main", which every page's main
 * part carries.
 */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:text-body-sm focus:shadow-raised"
    >
      Skip to the content
    </a>
  )
}
