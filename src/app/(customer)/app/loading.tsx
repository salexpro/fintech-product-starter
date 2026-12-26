/**
 * Shown inside the app's shell while a page of this area loads its data. A
 * page in two columns has a loading file of its own next to it.
 *
 * It lives here and not at the root on purpose. A loading file wraps
 * every page below it in a Suspense boundary, and Next.js prerenders the
 * fallback as the static shell of those pages. At the root that put the
 * fallback in the HTML of the landing page, with the content hidden until
 * a script swapped it in.
 */
export { PageSkeleton as default } from '~components/app/PageSkeleton'
