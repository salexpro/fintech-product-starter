import 'server-only'

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'

import type { Permission } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import type { Me } from '~lib/api/types'
import { DEMO_PATH, SIGN_IN_PATH } from '~lib/auth/paths'
import { EnvError } from '~lib/env'
import { getAuthAdapter } from '~server/auth'
import {
  AuthNotConfiguredError,
  type AuthAdapter,
  type AuthSession,
  type CredentialKind,
} from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import { getDb, type Db } from '~server/db/client'
import { isDatabaseUnavailable } from '~server/db/errors'
import { demoMode } from '~server/demo/mode'
import { isDatabaseConfigured, serverEnv } from '~server/env'

/** A signed-in person, as the pages see them. */
export interface PageViewer {
  session: AuthSession
  credentialKind: CredentialKind
  roles: Role[]
  permissions: Permission[]
}

/** The viewer in the shape of GET /api/v1/me, which is what the browser caches. */
export function meOf(
  viewer: PageViewer,
  stepUpEnforcement: 'on' | 'off' = serverEnv().STEP_UP_ENFORCEMENT
): Me {
  return {
    user: viewer.session.user,
    roles: viewer.roles,
    permissions: viewer.permissions,
    credentialKind: viewer.credentialKind,
    sessionExpiresAt: viewer.session.expiresAt.toISOString(),
    stepUpEnforced: stepUpEnforcement === 'on',
  }
}

/**
 * Who is looking at a page, or why nobody can be:
 *
 * - `signed_out`: no session. Send them to sign in.
 * - `not_configured`: this deployment has no database, or its auth
 *   provider is a stub. The page says so, calmly.
 * - `unavailable`: the database is configured and does not answer.
 */
export type PageAccess =
  | ({ status: 'ready' } & PageViewer)
  | { status: 'signed_out' }
  | { status: 'not_configured' }
  | { status: 'unavailable' }

export interface PageAccessDeps {
  databaseConfigured: boolean
  auth: () => AuthAdapter
  db: () => Db
}

const fromEnvironment = (): PageAccessDeps => ({
  databaseConfigured: isDatabaseConfigured(),
  auth: getAuthAdapter,
  db: getDb,
})

/**
 * The real access check for pages. The proxy only looks for a cookie.
 * This reads the session and the roles from the database, on every
 * request, and never throws for a missing database: the areas behind
 * sign-in must fail to a page, not to a stack trace.
 */
export async function resolvePageAccess(
  requestHeaders: Headers,
  deps: PageAccessDeps = fromEnvironment()
): Promise<PageAccess> {
  if (!deps.databaseConfigured) return { status: 'not_configured' }
  try {
    const auth = deps.auth()
    const session = await auth.getSession(requestHeaders)
    if (!session) return { status: 'signed_out' }
    return {
      status: 'ready',
      session,
      credentialKind: auth.credentialKind(session),
      ...(await accessOf(deps.db(), session.user.id)),
    }
  } catch (error) {
    if (error instanceof AuthNotConfiguredError || error instanceof EnvError) {
      return { status: 'not_configured' }
    }
    if (isDatabaseUnavailable(error)) return { status: 'unavailable' }
    throw error
  }
}

/**
 * resolvePageAccess for the request being rendered. A layout and its
 * page both ask, and `cache` gives them one answer per request: the
 * session and the roles are read once.
 */
export const getPageAccess = cache(async (): Promise<PageAccess> =>
  resolvePageAccess(await headers())
)

/**
 * Sends a signed-out visitor to sign in, and back to `next` afterwards.
 *
 * In demo mode it sends them to the demo page instead, where they pick
 * who to be, and which tells them that the demo starts fresh every
 * night: a session the nightly reset ended lands there.
 */
export function redirectToSignIn(next: string): never {
  const to = demoMode() ? DEMO_PATH : SIGN_IN_PATH
  redirect(`${to}?next=${encodeURIComponent(next)}`)
}
