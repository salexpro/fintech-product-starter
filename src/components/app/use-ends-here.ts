import { useEffect, useRef } from 'react'

import { pagesAreOld } from '~lib/after-write'

/**
 * For the page of something that moves by itself. When it ends while somebody
 * looks, the pages from before that are old (after-write.ts). Not for one that
 * had ended when it was opened: somebody who goes through their history keeps
 * the pages that were read ahead.
 */
export function useEndsHere(
  /** Undefined while nobody knows yet. */
  hasEnded: boolean | undefined
) {
  const wasMoving = useRef(false)
  useEffect(() => {
    if (hasEnded === false) wasMoving.current = true
    if (!hasEnded || !wasMoving.current) return
    wasMoving.current = false
    pagesAreOld()
  }, [hasEnded])
}
