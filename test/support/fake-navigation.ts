import { useSyncExternalStore } from 'react'
import { vi } from 'vitest'

/**
 * A stand-in for the browser's history and the parts of the Next.js
 * router that read the URL, for component tests of screens that keep
 * state in the query string.
 *
 * It keeps entries of search strings and a position. pushState adds an
 * entry after the one shown, as the browser does, and back and forward
 * move between them. window.location follows at once, as in a browser.
 * useSearchParams and usePathname read the entry shown, and follow
 * every move, as Next.js does with pushState and popstate.
 *
 *     vi.mock('next/navigation', async () =>
 *       (await import('~test/support/fake-navigation')).navigationModule()
 *     )
 *     beforeEach(() => fakeBrowser.reset('/ops/transfers'))
 *     afterEach(() => fakeBrowser.restore())
 */
function createFakeBrowser() {
  const listeners = new Set<() => void>()
  let entries = [{ pathname: '/', search: '' }]
  let index = 0
  let shown = new URLSearchParams('')
  let spy: { mockRestore(): void } | null = null
  let deferred = false

  const show = () => {
    shown = new URLSearchParams(entries[index].search)
    for (const listener of listeners) listener()
  }

  // The browser moves the address bar at once, whatever the router does
  const address = () => {
    const { pathname, search } = entries[index]
    window.history.replaceState(
      null,
      '',
      search ? `${pathname}?${search}` : pathname
    )
  }

  const browser = {
    /**
     * A fresh history with one entry, and pushState routed here. With
     * `defer`, a push shows a moment later, as the Next.js router does,
     * and not before the code that pushed has gone on.
     */
    reset(path = '/', search = '', options: { defer?: boolean } = {}) {
      entries = [{ pathname: path, search: search.replace(/^\?/, '') }]
      index = 0
      deferred = options.defer ?? false
      address()
      spy?.mockRestore()
      spy = vi
        .spyOn(window.history, 'pushState')
        .mockImplementation((_data, _unused, url) =>
          browser.push(String(url ?? ''))
        )
      show()
    },
    restore() {
      spy?.mockRestore()
      spy = null
    },
    /** A new entry after the one shown, as a link or pushState makes. */
    push(url: string) {
      const parsed = new URL(url, `http://localhost${entries[index].pathname}`)
      entries = [
        ...entries.slice(0, index + 1),
        { pathname: parsed.pathname, search: parsed.search.replace(/^\?/, '') },
      ]
      index += 1
      address()
      if (deferred) setTimeout(show, 0)
      else show()
    },
    back() {
      index = Math.max(0, index - 1)
      address()
      show()
    },
    forward() {
      index = Math.min(entries.length - 1, index + 1)
      address()
      show()
    },
    /** The search string of the entry shown, without the `?`. */
    get search() {
      return entries[index].search
    },
    get length() {
      return entries.length
    },
    get pathname() {
      return entries[index].pathname
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    params: () => shown,
    path: () => entries[index].pathname,
  }
  return browser
}

export const fakeBrowser = createFakeBrowser()

/** The mock of `next/navigation`, for vi.mock. */
export function navigationModule() {
  return {
    usePathname: () =>
      useSyncExternalStore(
        fakeBrowser.subscribe,
        fakeBrowser.path,
        fakeBrowser.path
      ),
    useSearchParams: () =>
      useSyncExternalStore(
        fakeBrowser.subscribe,
        fakeBrowser.params,
        fakeBrowser.params
      ),
    useRouter: () => ({
      push: (url: string) => fakeBrowser.push(url),
      replace: vi.fn(),
      back: () => fakeBrowser.back(),
      forward: () => fakeBrowser.forward(),
      refresh: vi.fn(),
      prefetch: vi.fn(),
    }),
  }
}
