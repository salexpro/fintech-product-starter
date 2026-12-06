import { demoMode } from '~server/demo/mode'

import { SwitchPersonLink } from './SwitchPersonLink'

/** What the banner says. */
export const DEMO_BANNER_TEXT =
  'Simulated money and market data. Resets nightly.'

/**
 * One line at the top of every page of the public demo, rendered by
 * the root layout. It sits in the flow of the page, above the page's
 * own header, and is in the HTML from the first paint, so nothing
 * moves when it shows and it covers nothing. A sticky header scrolls
 * past it and sticks as before. It is not an alert and cannot be
 * dismissed.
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
  return (
    <aside
      aria-label="Demo"
      data-demo-banner
      className="bg-surface-inverse px-3 py-1.5 text-center text-caption text-fg-inverse"
    >
      <p>
        {DEMO_BANNER_TEXT}
        <SwitchPersonLink />
      </p>
    </aside>
  )
}
