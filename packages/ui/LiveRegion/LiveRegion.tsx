'use client'

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

type Announce = (message: string) => void

const AnnounceContext = createContext<Announce | null>(null)

// Without a region there is nobody to tell. A part rendered on its own,
// in a test or a story, still works.
const nobody: Announce = () => {}

/**
 * One polite live region for a screen, mounted before anything is said
 * and kept mounted.
 *
 * A screen reader announces a change inside a live region it already
 * knows. A `role="status"` element that mounts together with its text
 * is often not announced at all, and a notice that comes and goes with
 * the state it reports is exactly that. So the region is here from the
 * start, and useAnnounce replaces the words inside it.
 *
 * Mount it once around the signed-in areas (the app's providers do) and
 * call useAnnounce wherever something changes that a person cannot see:
 *
 *     const announce = useAnnounce()
 *     // A status that arrived by polling
 *     useEffect(() => { if (changed) announce(`Now ${label}.`) }, [label])
 *
 * The region is polite: it waits for the screen reader to finish. Only
 * the latest message is kept.
 */
export function LiveRegion({ children }: { children?: ReactNode }) {
  const [message, setMessage] = useState({ id: 0, text: '' })
  const announce = useCallback<Announce>((text) => {
    setMessage((current) => ({ id: current.id + 1, text }))
  }, [])

  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-slot="live-region"
        className="sr-only"
      >
        {/* A new node for every message, so the same words twice are
            read twice */}
        {message.text && <span key={message.id}>{message.text}</span>}
      </div>
    </AnnounceContext.Provider>
  )
}

/**
 * Says something to screen reader users through the screen's
 * LiveRegion. The same function on every render. Does nothing when no
 * region is mounted.
 */
export function useAnnounce(): Announce {
  const announce = useContext(AnnounceContext)
  return useMemo(() => announce ?? nobody, [announce])
}
