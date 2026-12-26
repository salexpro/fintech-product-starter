import { describe, expect, it } from 'vitest'

import { requestDigest } from '~domain/step-up/digest'
import { isEvidenceFresh, isStepUpMethod } from '~domain/step-up/policy'
import {
  AuthNotConfiguredError,
  CREDENTIAL_KINDS,
  type AuthAdapter,
  type StepUpProof,
  type StepUpTarget,
  type StepUpVerifyContext,
  type UserSearch,
} from '~server/auth/adapter'
import type { AuthProvider } from '~server/auth/provider'
import type { Executor } from '~server/db/client'

/**
 * The contract every AuthAdapter keeps, as one test suite. Each adapter
 * runs it against its own way of making users and sessions:
 *
 *   describeAuthAdapter('better-auth', async () => harness)
 *
 * The app relies on exactly these behaviours, so an adapter that passes
 * can replace another without a change anywhere else.
 */
export interface SignedInUser {
  userId: string
  /** Request headers that carry the session. */
  headers: Headers
  /** A proof the adapter accepts at `now`, for a user with a factor. */
  validProof(now: Date): Promise<StepUpProof> | StepUpProof
  /** A proof of the right shape that the adapter must refuse. */
  wrongProof: StepUpProof
}

export interface AuthAdapterHarness {
  adapter: AuthAdapter
  /** What the adapter's database methods run on. */
  db: Executor
  /**
   * Makes a new user, with a second factor when asked, and signs them
   * in. Called again with `userId`, it opens another session for that
   * user.
   */
  signIn(options: {
    secondFactor: boolean
    userId?: string
  }): Promise<SignedInUser>
}

/** A withdrawal that somebody approves. */
const target: StepUpTarget = {
  scope: 'withdrawal:create',
  requestDigest: requestDigest({
    operationId: 'createWithdrawal',
    body: { amount: '5.00', fundingSourceId: 'bank_1' },
  }),
}

/** What a step-up route tells the adapter about a request. */
const contextOf = (
  { headers }: { headers: Headers },
  now: Date,
  db: Executor
): StepUpVerifyContext => ({
  db,
  headers,
  now,
  url: 'http://localhost:3000/api/v1/step-up/verify',
  ...target,
})

export function describeAuthAdapter(
  name: string,
  setup: () => Promise<AuthAdapterHarness> | AuthAdapterHarness
) {
  describe(`AuthAdapter contract: ${name}`, () => {
    let cached: Promise<AuthAdapterHarness> | undefined
    const harness = () => (cached ??= Promise.resolve(setup()))

    describe('getSession', () => {
      it('returns null for a request without credentials', async () => {
        const { adapter } = await harness()
        expect(await adapter.getSession(new Headers())).toBeNull()
      })

      it('returns null for credentials it does not know', async () => {
        const { adapter } = await harness()
        const headers = new Headers({
          cookie: 'session=not-a-session',
          authorization: 'Bearer not-a-token',
        })
        expect(await adapter.getSession(headers)).toBeNull()
      })

      it('returns the user and a session that has not expired', async () => {
        const { adapter, signIn } = await harness()
        const user = await signIn({ secondFactor: false })
        const session = await adapter.getSession(user.headers)

        expect(session).not.toBeNull()
        expect(session!.id).toEqual(expect.any(String))
        expect(session!.id).not.toBe('')
        expect(session!.user.id).toBe(user.userId)
        expect(session!.user.email).toMatch(/@/)
        expect(session!.user.name).toEqual(expect.any(String))
        expect(session!.user.twoFactorEnabled).toBe(false)
        expect(session!.expiresAt.getTime()).toBeGreaterThan(Date.now())
      })

      it('gives two sessions of one user different ids', async () => {
        const { adapter, signIn } = await harness()
        const first = await signIn({ secondFactor: false })
        const second = await signIn({
          secondFactor: false,
          userId: first.userId,
        })
        const [a, b] = await Promise.all([
          adapter.getSession(first.headers),
          adapter.getSession(second.headers),
        ])
        expect(a!.user.id).toBe(b!.user.id)
        expect(a!.id).not.toBe(b!.id)
      })
    })

    describe('credentialKind', () => {
      it('names a known kind', async () => {
        const { adapter, signIn } = await harness()
        const user = await signIn({ secondFactor: false })
        const session = await adapter.getSession(user.headers)
        expect(CREDENTIAL_KINDS).toContain(adapter.credentialKind(session!))
      })
    })

    describe('stepUp.methods', () => {
      it('is empty for a user without a second factor', async () => {
        const { adapter, signIn } = await harness()
        const user = await signIn({ secondFactor: false })
        const session = await adapter.getSession(user.headers)
        expect(await adapter.stepUp.methods(session!)).toEqual([])
      })

      it('lists known methods for a user with one', async () => {
        const { adapter, signIn } = await harness()
        const user = await signIn({ secondFactor: true })
        const session = await adapter.getSession(user.headers)
        const methods = await adapter.stepUp.methods(session!)
        expect(methods.length).toBeGreaterThan(0)
        expect(methods.every(isStepUpMethod)).toBe(true)
        expect(session!.user.twoFactorEnabled).toBe(true)
      })
    })

    describe('stepUp.verify', () => {
      it('accepts a valid proof and says how and when', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: true })
        const session = await adapter.getSession(user.headers)
        const now = new Date()

        const result = await adapter.stepUp.verify(
          session!,
          await user.validProof(now),
          contextOf(user, now, db)
        )

        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(await adapter.stepUp.methods(session!)).toContain(
          result.evidence.method
        )
        // Fresh enough to become a grant for the tightest scope
        expect(
          isEvidenceFresh('withdrawal:create', result.evidence.verifiedAt, now)
        ).toBe(true)
        if (result.evidence.reference !== undefined) {
          expect(result.evidence.reference).not.toBe('')
        }
      })

      it('refuses a wrong proof', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: true })
        const session = await adapter.getSession(user.headers)
        expect(
          await adapter.stepUp.verify(
            session!,
            user.wrongProof,
            contextOf(user, new Date(), db)
          )
        ).toEqual({ ok: false, reason: 'invalid_proof' })
      })

      it('refuses a user who has no second factor', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: false })
        const session = await adapter.getSession(user.headers)
        const result = await adapter.stepUp.verify(
          session!,
          user.wrongProof,
          contextOf(user, new Date(), db)
        )
        expect(result.ok).toBe(false)
      })

      it('names the same proof the same way twice, so a replay can be refused', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: true })
        const session = await adapter.getSession(user.headers)
        const now = new Date()
        const proof = await user.validProof(now)
        const context = contextOf(user, now, db)

        const first = await adapter.stepUp.verify(session!, proof, context)
        const second = await adapter.stepUp.verify(session!, proof, context)

        expect(first.ok && second.ok).toBe(true)
        if (!first.ok || !second.ok) return
        expect(first.evidence.reference).toBeDefined()
        expect(second.evidence.reference).toBe(first.evidence.reference)
      })

      it('leaves the session as it was', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: true })
        const before = await adapter.getSession(user.headers)
        const now = new Date()

        await adapter.stepUp.verify(
          before!,
          await user.validProof(now),
          contextOf(user, now, db)
        )
        await adapter.stepUp.verify(
          before!,
          user.wrongProof,
          contextOf(user, now, db)
        )

        const after = await adapter.getSession(user.headers)
        expect(after?.id).toBe(before!.id)
      })
    })

    describe('passkeys', () => {
      it('are null, or start with none and refuse a passkey nobody added', async () => {
        const { adapter, db, signIn } = await harness()
        if (!adapter.passkeys) return
        const user = await signIn({ secondFactor: true })
        const session = await adapter.getSession(user.headers)
        const now = new Date()

        expect(await adapter.passkeys.list(db, user.userId)).toEqual([])
        expect(
          await adapter.passkeys.startStepUp(db, session!, target, now)
        ).toBeNull()
        expect(
          await adapter.passkeys.remove(db, user.userId, crypto.randomUUID())
        ).toBeNull()
        expect(
          await adapter.stepUp.verify(
            session!,
            {
              method: 'passkey',
              challengeId: crypto.randomUUID(),
              response: {
                id: 'AAAA',
                rawId: 'AAAA',
                type: 'public-key',
                response: {
                  clientDataJSON: 'AAAA',
                  authenticatorData: 'AAAA',
                  signature: 'AAAA',
                },
              },
            },
            contextOf(user, now, db)
          )
        ).toEqual({ ok: false, reason: 'invalid_proof' })
      })
    })

    describe('sessions.revokeOthers', () => {
      it('ends the other sessions of the user and nothing else', async () => {
        const { adapter, db, signIn } = await harness()
        const current = await signIn({ secondFactor: false })
        const other = await signIn({
          secondFactor: false,
          userId: current.userId,
        })
        const stranger = await signIn({ secondFactor: false })
        const session = await adapter.getSession(current.headers)

        expect(await adapter.sessions.revokeOthers(db, session!)).toBe(1)

        expect(await adapter.getSession(other.headers)).toBeNull()
        expect((await adapter.getSession(current.headers))?.id).toBe(
          session!.id
        )
        expect(await adapter.getSession(stranger.headers)).not.toBeNull()
      })

      it('returns zero when there is nothing to end', async () => {
        const { adapter, db, signIn } = await harness()
        const only = await signIn({ secondFactor: false })
        const session = await adapter.getSession(only.headers)
        expect(await adapter.sessions.revokeOthers(db, session!)).toBe(0)
      })
    })

    describe('sessions.revokeAll', () => {
      it('ends every session of one user, and of nobody else', async () => {
        const { adapter, db, signIn } = await harness()
        const first = await signIn({ secondFactor: false })
        const { userId } = first
        const second = await signIn({ secondFactor: false, userId })
        const stranger = await signIn({ secondFactor: false })

        expect(await adapter.sessions.revokeAll(db, userId)).toBe(2)

        expect(await adapter.getSession(first.headers)).toBeNull()
        expect(await adapter.getSession(second.headers)).toBeNull()
        expect(await adapter.getSession(stranger.headers)).not.toBeNull()
        expect(await adapter.sessions.revokeAll(db, userId)).toBe(0)
      })
    })

    describe('users.search', () => {
      const someone = async () => {
        const { adapter, db, signIn } = await harness()
        const { userId } = await signIn({ secondFactor: false })
        const { email, name } = (await adapter.users.find(db, userId))!
        const search = async (query: UserSearch, limit = 200) =>
          (await adapter.users.search(db, query, limit)).map(({ id }) => id)
        return { userId, email, name, search }
      }

      it('finds a whole address in any case, and no part of one', async () => {
        const { userId, email, search } = await someone()
        expect(await search({ email })).toEqual([userId])
        expect(await search({ email: email.toUpperCase() })).toEqual([userId])
        expect(await search({ email: email.slice(1) })).toEqual([])
        expect(await search({ email: email.slice(0, -1) })).toEqual([])
      })

      it('finds a name by the start of its parts, in any case and order', async () => {
        const { userId, name, search } = await someone()
        const nameWords = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
        const starts = nameWords.map((word) => word.slice(0, 3).toUpperCase())
        expect(await search({ nameWords })).toContain(userId)
        expect(await search({ nameWords: starts.reverse() })).toContain(userId)
        expect(
          await search({ nameWords: [...starts, 'nobody'] })
        ).not.toContain(userId)
        // The start of a part, and not the middle of one
        const [first] = nameWords
        expect(await search({ nameWords: [first.slice(1)] })).toEqual([])
        expect(await search({ nameWords: [first] }, 1)).toHaveLength(1)
      })
    })

    describe('users', () => {
      it('finds a user by id and returns null for an unknown id', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: true })
        expect(await adapter.users.find(db, user.userId)).toMatchObject({
          id: user.userId,
          twoFactorEnabled: true,
        })
        expect(await adapter.users.find(db, 'no-such-user')).toBeNull()
      })

      it('finds several users by id in one call, and leaves out the ids it does not know', async () => {
        const { adapter, db, signIn } = await harness()
        const one = await signIn({ secondFactor: false })
        const two = await signIn({ secondFactor: true })

        const found = await adapter.users.findMany(db, [
          one.userId,
          'no-such-user',
          two.userId,
          one.userId,
        ])
        expect(found.map((user) => user.id).sort()).toEqual(
          [one.userId, two.userId].sort()
        )
        expect(found.find((user) => user.id === two.userId)).toMatchObject({
          email: expect.stringMatching(/@/),
          name: expect.any(String),
          twoFactorEnabled: true,
        })
        expect(await adapter.users.findMany(db, [])).toEqual([])
      })

      it('lists users, a page at a time', async () => {
        const { adapter, db, signIn } = await harness()
        const user = await signIn({ secondFactor: false })
        await signIn({ secondFactor: false })

        const all = await adapter.users.list(db, { limit: 200 })
        expect(all.map((entry) => entry.id)).toContain(user.userId)
        expect(await adapter.users.list(db, { limit: 1 })).toHaveLength(1)
        const [first] = await adapter.users.list(db, { limit: 1 })
        const [second] = await adapter.users.list(db, { limit: 1, offset: 1 })
        expect(second.id).not.toBe(first.id)
      })
    })
  })
}

/**
 * The contract of an adapter that is not wired yet: it says so, by
 * name, from every method. Nothing may half work. When you wire a
 * provider, move its test from this suite to describeAuthAdapter.
 */
export function describeUnwiredAuthAdapter(
  provider: AuthProvider,
  create: () => AuthAdapter
) {
  describe(`AuthAdapter contract: ${provider} (not wired)`, () => {
    const adapter = create()
    const session = {
      id: 'session',
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'user',
        email: 'user@example.org',
        name: 'User',
        twoFactorEnabled: true,
      },
    }
    const db = {} as Executor
    const context = contextOf({ headers: new Headers() }, new Date(), db)

    it('names its provider', () => {
      expect(adapter.provider).toBe(provider)
    })

    it('says that passkeys are kept on the other side', () => {
      expect(adapter.passkeys).toBeNull()
    })

    it.each<[string, () => unknown]>([
      ['getSession', () => adapter.getSession(new Headers())],
      ['credentialKind', async () => adapter.credentialKind(session)],
      ['stepUp.methods', () => adapter.stepUp.methods(session)],
      [
        'stepUp.verify',
        () => adapter.stepUp.verify(session, { method: 'provider' }, context),
      ],
      [
        'sessions.revokeOthers',
        () => adapter.sessions.revokeOthers(db, session),
      ],
      ['sessions.revokeAll', () => adapter.sessions.revokeAll(db, 'user')],
      ['users.find', () => adapter.users.find(db, 'user')],
      ['users.findMany', () => adapter.users.findMany(db, ['user'])],
      ['users.list', () => adapter.users.list(db)],
      [
        'users.search',
        () => adapter.users.search(db, { email: 'a@example.org' }, 1),
      ],
    ])('%s throws AuthNotConfiguredError', async (operation, call) => {
      const error = await Promise.resolve()
        .then(call)
        .then(
          () => null,
          (thrown: unknown) => thrown
        )
      expect(error).toBeInstanceOf(AuthNotConfiguredError)
      expect(error).toMatchObject({ provider, operation })
      expect((error as Error).message).toContain(`docs/auth/${provider}.md`)
    })
  })
}
