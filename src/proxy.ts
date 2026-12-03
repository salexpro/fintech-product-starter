import { NextResponse, type NextRequest } from 'next/server'

import { DEMO_PATH, safeNextPath, SIGN_IN_PATH } from '~lib/auth/paths'
import { hasSessionCookie } from '~lib/auth/session-cookie'
import { demoMode } from '~server/demo/mode'

/**
 * Sends a visitor without a session cookie from the product or the ops
 * console to sign-in, and remembers where they were going. In demo mode
 * it sends them to the demo page instead, to pick who to be.
 *
 * This is a shortcut, not the access check. It looks at whether a
 * cookie is present and nothing else: it cannot tell a live session
 * from a stale or forged one. The layouts of both areas read the
 * session on the server for every request, and the API checks it again
 * on every call.
 *
 * It sets no headers. The security headers and the content security
 * policy come from next.config.ts.
 */
export function proxy(request: NextRequest) {
  if (hasSessionCookie(request.cookies)) return NextResponse.next()

  const signIn = request.nextUrl.clone()
  signIn.pathname = demoMode() ? DEMO_PATH : SIGN_IN_PATH
  signIn.search = ''
  signIn.searchParams.set('next', safeNextPath(request.nextUrl.pathname))
  return NextResponse.redirect(signIn)
}

export const config = {
  matcher: ['/app/:path*', '/ops/:path*'],
}
