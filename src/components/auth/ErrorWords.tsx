'use client'

import { usePathname } from 'next/navigation'

import { useDemoCaps } from '~components/demo/demo-caps'
import { isUnauthenticated } from '~lib/api/errors'
import { passkeyMessage } from '~lib/auth/passkeys'
import { DEMO_PATH, SIGN_IN_PATH } from '~lib/auth/paths'

/**
 * What went wrong with a form, for the person in front of it. When their
 * session has ended the words are a link: to sign in, and from there back to
 * this page.
 */
export function ErrorWords({ error }: { error: unknown }) {
  const words = passkeyMessage(error)
  return isUnauthenticated(error) ? <SignInAgain>{words}</SignInAgain> : words
}

function SignInAgain({ children }: { children: string }) {
  const pathname = usePathname()
  const signIn = useDemoCaps() ? DEMO_PATH : SIGN_IN_PATH
  return (
    // A full load, so nothing of the session that ended stays in this tab
    <a
      href={`${signIn}?next=${encodeURIComponent(pathname)}`}
      className="rounded-sm underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </a>
  )
}
