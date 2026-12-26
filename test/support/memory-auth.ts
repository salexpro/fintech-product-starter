import type {
  AuthAdapter,
  AuthSession,
  AuthUser,
  CredentialKind,
} from '~server/auth/adapter'

/**
 * An AuthAdapter that keeps users and sessions in memory, for tests of
 * everything that sits on top of the adapter. It runs the same contract
 * suite as the real ones, so it cannot drift into behaviour they do not
 * have.
 *
 * A request carries a session as `Authorization: Bearer <token>`.
 */
export interface MemoryAuth {
  adapter: AuthAdapter
  addUser(user?: Partial<AuthUser> & { totpCode?: string }): AuthUser
  /** Opens a session and returns the request headers that carry it. */
  signIn(
    userId: string,
    options?: { credentialKind?: CredentialKind; expiresAt?: Date }
  ): { headers: Headers; session: AuthSession }
}

interface StoredSession {
  token: string
  session: AuthSession
  credentialKind: CredentialKind
}

export function createMemoryAuth(): MemoryAuth {
  const users = new Map<string, AuthUser>()
  const codes = new Map<string, string>()
  const sessions = new Map<string, StoredSession>()
  let counter = 0

  const next = (prefix: string) => {
    counter += 1
    return `${prefix}_${counter}_${crypto.randomUUID().slice(0, 8)}`
  }

  const adapter: AuthAdapter = {
    provider: 'better-auth',

    async getSession(headers) {
      const token = headers.get('authorization')?.replace(/^Bearer /, '')
      const stored = token ? sessions.get(token) : undefined
      if (!stored) return null
      if (stored.session.expiresAt.getTime() <= Date.now()) return null
      const user = users.get(stored.session.user.id)
      return user ? { ...stored.session, user } : null
    },

    credentialKind(session) {
      for (const stored of sessions.values()) {
        if (stored.session.id === session.id) return stored.credentialKind
      }
      return 'session'
    },

    stepUp: {
      async methods(session) {
        return codes.has(session.user.id) ? ['totp'] : []
      },
      async verify(session, proof, { now }) {
        if (proof.method !== 'totp') {
          return { ok: false, reason: 'method_not_supported' }
        }
        const code = codes.get(session.user.id)
        if (code === undefined) return { ok: false, reason: 'not_enrolled' }
        if (proof.code !== code) return { ok: false, reason: 'invalid_proof' }
        return {
          ok: true,
          evidence: {
            method: 'totp',
            verifiedAt: now,
            reference: `memory:${session.user.id}:${code}:${Math.floor(now.getTime() / 30_000)}`,
          },
        }
      },
    },

    // Passkeys need rows: they are tested on a real database
    passkeys: null,
    recovery: null,

    sessions: {
      async revokeOthers(_db, session) {
        let ended = 0
        for (const [token, stored] of sessions) {
          if (
            stored.session.user.id === session.user.id &&
            stored.session.id !== session.id
          ) {
            sessions.delete(token)
            ended += 1
          }
        }
        return ended
      },
      async revokeAll(_db, userId) {
        let ended = 0
        for (const [token, stored] of sessions) {
          if (stored.session.user.id !== userId) continue
          sessions.delete(token)
          ended += 1
        }
        return ended
      },
    },

    users: {
      async find(_db, id) {
        return users.get(id) ?? null
      },
      async findMany(_db, ids) {
        return [...new Set(ids)].flatMap((id) => {
          const user = users.get(id)
          return user ? [user] : []
        })
      },
      async list(_db, { limit = 100, offset = 0 } = {}) {
        return [...users.values()]
          .sort(
            (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
          )
          .slice(offset, offset + limit)
      },
      async search(_db, query, limit) {
        const isFound = (user: AuthUser) => {
          if ('email' in query) {
            return user.email.toLowerCase() === query.email.toLowerCase()
          }
          const parts = user.name.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)
          return query.nameWords.every((word) =>
            parts.some((part) => part.startsWith(word.toLowerCase()))
          )
        }
        return [...users.values()]
          .filter(isFound)
          .sort(
            (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
          )
          .slice(0, limit)
      },
    },
  }

  return {
    adapter,

    addUser({ totpCode, ...overrides } = {}) {
      const id = overrides.id ?? next('user')
      const user: AuthUser = {
        id,
        email: `${id}@example.org`,
        name: `User ${id}`,
        twoFactorEnabled: totpCode !== undefined,
        ...overrides,
      }
      users.set(id, user)
      if (totpCode !== undefined) codes.set(id, totpCode)
      return user
    },

    signIn(userId, options = {}) {
      const user = users.get(userId)
      if (!user) throw new Error(`No such user: ${userId}`)
      const token = next('token')
      const session: AuthSession = {
        id: next('session'),
        user,
        expiresAt: options.expiresAt ?? new Date(Date.now() + 60 * 60_000),
      }
      sessions.set(token, {
        token,
        session,
        credentialKind: options.credentialKind ?? 'session',
      })
      return {
        headers: new Headers({ authorization: `Bearer ${token}` }),
        session,
      }
    },
  }
}
