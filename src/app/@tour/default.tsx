/**
 * A slot of the root layout, on every page but the landing page. The
 * layout itself is written at build time for the landing page, so it
 * cannot ask who is there. This part of it is rendered with each request.
 *
 * It is empty but in the demo's build (next.config.ts).
 */
export { TourSlot as default } from '~components/demo/tour/slot'
