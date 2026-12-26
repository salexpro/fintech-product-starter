import { useEffect } from 'react'

/** Whether a click on a link takes this page away and loads no other one. */
function leavesInside(event: MouseEvent): boolean {
  if (event.button !== 0) return false
  // To another tab, or a download: this page stays
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false
  }
  const link = (event.target as Element | null)?.closest('a')
  if (!link?.href || link.target === '_blank' || link.download) return false
  const { origin, pathname, search } = window.location
  if (link.origin !== origin) return false
  return link.pathname !== pathname || link.search !== search
}

/**
 * Asks before the person leaves something that cannot be shown again.
 *
 * A reload, a closed tab and another site are the browser's to ask about, in
 * its own words. A link inside the app loads no page, so the browser stays
 * silent: here the question comes before the link is followed. So does Back,
 * in a browser that lets a page stop it.
 */
export function useLeaveWarning(isOn: boolean, question: string) {
  useEffect(() => {
    if (!isOn) return
    const stop = new AbortController()
    const { signal } = stop

    /** Asks. After a yes nothing asks again. */
    const mayLeave = () => {
      const may = window.confirm(question)
      if (may) stop.abort()
      return may
    }
    window.addEventListener('beforeunload', (event) => event.preventDefault(), {
      signal,
    })
    // On the way down, before the router hears of the click
    document.addEventListener(
      'click',
      (event) => {
        if (!leavesInside(event) || mayLeave()) return
        event.preventDefault()
        event.stopPropagation()
      },
      { capture: true, signal }
    )
    if ('navigation' in window) {
      window.navigation.addEventListener(
        'navigate',
        (event) => {
          const { navigationType, destination, cancelable } = event
          if (navigationType !== 'traverse' || !destination.sameDocument) return
          if (cancelable && !mayLeave()) event.preventDefault()
        },
        { signal }
      )
    }
    return () => stop.abort()
  }, [isOn, question])
}
