import { demoMode } from '~server/demo/mode'

import { DEMO_BANNER_TEXT } from './banner-text'
import { DemoBannerBar } from './DemoBannerBar'

export { DEMO_BANNER_TEXT }

/**
 * One line at the top of the pages of the public demo, rendered by
 * the root layout. It sits in the flow of the page, above the page's
 * own header, and is in the HTML from the first paint, so nothing
 * moves when it shows and it covers nothing. A sticky header scrolls
 * past it and sticks as before. It is not an alert and cannot be
 * dismissed.
 *
 * The landing page leaves it out: it is about the starter, and shows
 * no money to act on (DemoBannerBar.tsx).
 *
 * In the app and the console it ends with a link to /demo, "Switch
 * person", which is how a visitor goes on as someone else.
 *
 * Being in the flow, it would make a page that fills the screen taller
 * than the screen by its height. `data-demo-banner` is what the
 * min-h-frame utility in globals.css looks for, to give such a page
 * the height the banner leaves instead.
 *
 * Outside demo mode it renders nothing, and the pages of a normal
 * deployment are the same as without it.
 */
export function DemoBanner() {
  if (!demoMode()) return null
  return <DemoBannerBar />
}
