import { useSyncExternalStore } from 'react'
import { vi } from 'vitest'

/**
 * A stand-in for the browser's history and the parts of the Next.js
 * router that read the URL, for component tests of screens that keep
 * state in the query string.
 *
 * It keeps entries of search strings and a position. pushState adds an
 * entry after the one shown, as the browser does, and back and forward
 * move between them. useSearchParams and usePathname read the entry
 * shown, and follow every move, as Next.js does with pushState and
 * popstate.
 *
 *     vi.mock('next/navigation', async () =>
 *       (await import('~test/support/fake-navigation')).navigationModule()
 *     )
 *     beforeEach(() => fakeBrowser.reset('/ops/transfers'))
 *     afterEach(() => fakeBrowser.restore())
 */
function createFakeBrowser() {
  const listeners = new Set<() => void>()
  let pathname = '/'
  let entries = ['']
  let index = 0
  let shown = new URLSearchParams('')
  let spy: { mockRestore(): void } | null = null

  const show = () => {
    shown = new URLSearchParams(entries[index])
    for (const listener of listeners) listener()
  }

  return {
    /** A fresh history with one entry, and pushState routed here. */
    reset(path = '/', search = '') {
      pathname = path
      entries = [search.replace(/^\?/, '')]
      index = 0
      spy?.mockRestore()
      spy = vi
        .spyOn(window.history, 'pushState')
        .mockImplementation((_data, _unused, url) =>
          this.push(String(url ?? ''))
        )
      show()
    },
    restore() {
      spy?.mockRestore()
      spy = null
    },
    push(url: string) {
      const parsed = new URL(url, `http://localhost${pathname}`)
      entries = [
        ...entries.slice(0, index + 1),
        parsed.search.replace(/^\?/, ''),
      ]
      index += 1
      show()
    },
    back() {
      index = Math.max(0, index - 1)
      show()
    },
    forward() {
      index = Math.min(entries.length - 1, index + 1)
      show()
    },
    /** The search string of the entry shown, without the `?`. */
    get search() {
      return entries[index]
    },
    get length() {
      return entries.length
    },
    get pathname() {
      return pathname
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    params: () => shown,
  }
}

export const fakeBrowser = createFakeBrowser()

/** The mock of `next/navigation`, for vi.mock. */
export function navigationModule() {
  return {
    usePathname: () => fakeBrowser.pathname,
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
