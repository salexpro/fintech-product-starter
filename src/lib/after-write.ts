/**
 * What this tab knows is old after a write, and what is done about it.
 *
 * Pages that were read ahead (AppLink), or seen a moment ago, are of the time
 * before the write, so none of them may be shown after it. They are dropped
 * as somebody leaves for another page, and not at the write itself: Next.js
 * can only drop them by drawing the page on screen again, and that page may
 * hold something that is shown once, such as a new key or somebody's backup
 * codes.
 *
 * The client of the API says when something was written (writesMiddleware), so
 * it holds for every write, however a form sends it.
 */

interface Tab {
  /** Makes the router forget the pages it has. */
  dropPages: () => void
  /** Has each list read again when it is next opened. Asks for nothing now. */
  markOld: () => void
  /** Asks again for everything that is on screen, and later for the rest. */
  askAgain: () => void
}

let tab: Tab | null = null
let arePagesOld = false

/** What the tab does when it has to. Answers how to end that. */
export function knowTab(known: Tab) {
  tab = known
  return () => {
    if (tab === known) tab = null
  }
}

/**
 * Something was written, or a screen saw that something has changed. What the
 * browser keeps is of the time before as well. The Back button opens a page
 * with it, and a list without the deposit that was just sent invites to send
 * it again.
 */
export function pagesAreOld() {
  arePagesOld = true
  tab?.markOld()
}

/**
 * A write went out and nobody knows whether it arrived. It may have, so what
 * is on screen is asked for again: somebody who looks whether their deposit
 * is there must not see a list from before it, and send it once more.
 */
export function writeWasLost() {
  arePagesOld = true
  tab?.askAgain()
}

/** On the way to another page: forgets the old ones. */
export function forgetOldPages() {
  if (!arePagesOld) return
  arePagesOld = false
  tab?.dropPages()
}
