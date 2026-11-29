import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { STEP_UP_SCOPES, type StepUpScope } from '~domain/step-up/policy'
import { createDb, createPool, withTx, type Db } from '~server/db/client'
import { auditLog, stepUpGrants } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import type { AuthSession, CredentialKind } from './adapter'
import { issueGrant, purgeExpiredGrants, redeemGrant } from './step-up-grants'
import {
  requireStepUp,
  StepUpNotSupportedError,
  StepUpRequiredError,
  StepUpUnavailableError,
  type StepUpPass,
} from './step-up-guard'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

const now = new Date('2026-06-01T10:00:00Z')
const later = (seconds: number) => new Date(now.getTime() + seconds * 1000)

let counter = 0
/** A new user with one session. Tests never share either. */
function someone(): AuthSession {
  counter += 1
  return {
    id: `session_${counter}`,
    expiresAt: later(3600),
    user: {
      id: `user_${counter}`,
      email: `user_${counter}@example.org`,
      name: `User ${counter}`,
      twoFactorEnabled: true,
    },
  }
}

const grantFor = (
  session: AuthSession,
  scope: StepUpScope,
  options: { verifiedAt?: Date; at?: Date; reference?: string } = {}
) =>
  issueGrant(t.db, {
    userId: session.user.id,
    sessionId: session.id,
    scope,
    evidence: {
      method: 'totp',
      verifiedAt: options.verifiedAt ?? now,
      reference: options.reference,
    },
    now: options.at ?? now,
  })

/** Runs the guard the way a route does: inside the transaction of a write. */
function guard(
  session: AuthSession,
  scope: StepUpScope,
  options: {
    at?: Date
    enforcement?: 'on' | 'off'
    credentialKind?: CredentialKind
    db?: Db
    /** Stands in for the write. Throw from it to make the write fail. */
    write?: () => Promise<void>
  } = {}
): Promise<StepUpPass> {
  return withTx(options.db ?? t.db, async (tx) => {
    const pass = await requireStepUp(scope)({
      tx,
      session,
      credentialKind: options.credentialKind ?? 'session',
      actorType: 'user',
      enforcement: options.enforcement ?? 'on',
      operationId: 'testOperation',
      requestId: 'req_guard_test',
      now: options.at ?? now,
    })
    await options.write?.()
    return pass
  })
}

const grantsOf = (session: AuthSession) =>
  t.db
    .select()
    .from(stepUpGrants)
    .where(eq(stepUpGrants.userId, session.user.id))

describe('requireStepUp: the guard matrix', () => {
  it('no grant: refuses with the scope to verify for', async () => {
    const session = someone()
    const error = await guard(session, 'security:change').catch((e) => e)
    expect(error).toBeInstanceOf(StepUpRequiredError)
    expect(error).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      scope: 'security:change',
    })
  })

  it('valid grant: passes and says which grant', async () => {
    const session = someone()
    const issued = await grantFor(session, 'security:change')
    const pass = await guard(session, 'security:change')
    expect(pass).toMatchObject({
      passed: 'grant',
      grant: { id: issued.issued && issued.grant.id },
    })
  })

  it('expired grant: refuses from the moment of expiry', async () => {
    const session = someone()
    await grantFor(session, 'security:change')

    await expect(
      guard(session, 'security:change', { at: later(599) })
    ).resolves.toMatchObject({ passed: 'grant' })
    await expect(
      guard(session, 'security:change', { at: later(600) })
    ).rejects.toBeInstanceOf(StepUpRequiredError)
  })

  it('wrong scope: a grant covers its own scope and no other', async () => {
    const session = someone()
    await grantFor(session, 'security:change')

    for (const scope of STEP_UP_SCOPES) {
      const attempt = guard(session, scope)
      if (scope === 'security:change') {
        await expect(attempt).resolves.toMatchObject({ passed: 'grant' })
      } else {
        await expect(attempt).rejects.toBeInstanceOf(StepUpRequiredError)
      }
    }
  })

  it('wrong user: the grant of one user does nothing for another', async () => {
    const owner = someone()
    const other = someone()
    await grantFor(owner, 'ops:role:assign')

    await expect(guard(other, 'ops:role:assign')).rejects.toBeInstanceOf(
      StepUpRequiredError
    )
    // Not even with the same session id
    await expect(
      guard({ ...other, id: owner.id }, 'ops:role:assign')
    ).rejects.toBeInstanceOf(StepUpRequiredError)
  })

  it('wrong session: another session of the same user has to verify too', async () => {
    const session = someone()
    await grantFor(session, 'security:change')
    await expect(
      guard({ ...session, id: 'another-session' }, 'security:change')
    ).rejects.toBeInstanceOf(StepUpRequiredError)
  })

  it('single-use reuse: the grant works once', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create')

    await expect(guard(session, 'withdrawal:create')).resolves.toMatchObject({
      passed: 'grant',
      grant: { consumedAt: now },
    })
    await expect(guard(session, 'withdrawal:create')).rejects.toBeInstanceOf(
      StepUpRequiredError
    )
  })

  it('a grant that is not single use covers every write in its window', async () => {
    const session = someone()
    await grantFor(session, 'ops:role:assign')
    for (let i = 0; i < 3; i += 1) {
      await expect(guard(session, 'ops:role:assign')).resolves.toMatchObject({
        passed: 'grant',
        grant: { consumedAt: null },
      })
    }
  })

  it('database down: fails closed', async () => {
    const session = someone()
    // A database that accepts the transaction and then cannot answer
    // the question the guard asks
    const broken = await createTestDb()
    try {
      await broken.db.execute(sql`DROP TABLE step_up_grants`)
      const error = await guard(session, 'security:change', {
        db: broken.db,
      }).catch((e) => e)
      expect(error).toBeInstanceOf(StepUpUnavailableError)
      expect(error).toMatchObject({
        code: 'STEP_UP_UNAVAILABLE',
        scope: 'security:change',
      })
    } finally {
      await broken.close()
    }
  })

  it('database unreachable: nothing passes either', async () => {
    const session = someone()
    // Nothing listens on port 1
    const pool = createPool('postgres://acme:acme@127.0.0.1:1/acme', {
      connectionTimeoutMillis: 500,
    })
    try {
      await expect(
        guard(session, 'security:change', { db: createDb(pool) })
      ).rejects.toThrow()
    } finally {
      await pool.end()
    }
  })

  it('kill switch on: lets the request through and writes a critical audit row each time', async () => {
    const session = someone()
    const auditRows = () =>
      t.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'auth.step_up.bypassed'),
            eq(auditLog.actorId, session.user.id)
          )
        )

    for (let i = 0; i < 2; i += 1) {
      await expect(
        guard(session, 'withdrawal:create', { enforcement: 'off' })
      ).resolves.toEqual({ passed: 'bypass' })
    }

    const rows = await auditRows()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      severity: 'critical',
      actorType: 'user',
      entityType: 'api_operation',
      entityId: 'testOperation',
      trigger: 'api',
      requestId: 'req_guard_test',
      after: {
        scope: 'withdrawal:create',
        sessionId: session.id,
        reason: 'enforcement_off',
      },
    })
  })

  it('kill switch on: a write that fails leaves no audit row behind', async () => {
    const session = someone()
    await expect(
      guard(session, 'security:change', {
        enforcement: 'off',
        write: async () => {
          throw new Error('the write failed')
        },
      })
    ).rejects.toThrow('the write failed')
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.actorId, session.user.id))
    expect(rows).toHaveLength(0)
  })

  it('kill switch on: a live grant is not spent', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create')
    await guard(session, 'withdrawal:create', { enforcement: 'off' })
    const [grant] = await grantsOf(session)
    expect(grant.consumedAt).toBeNull()
  })

  it('credential without a UI: refused outright, grant or no grant', async () => {
    const session = someone()
    const refused = async () => {
      const error = await guard(session, 'api_key:rotate', {
        credentialKind: 'api_key',
      }).catch((e) => e)
      expect(error).toBeInstanceOf(StepUpNotSupportedError)
      expect(error).toMatchObject({
        code: 'STEP_UP_NOT_SUPPORTED',
        credentialKind: 'api_key',
      })
    }
    await refused()
    await grantFor(session, 'api_key:rotate')
    await refused()
  })

  it('credential without a UI: the kill switch does not open the door', async () => {
    const session = someone()
    await expect(
      guard(session, 'api_key:rotate', {
        credentialKind: 'api_key',
        enforcement: 'off',
      })
    ).rejects.toBeInstanceOf(StepUpNotSupportedError)
  })
})

describe('a single-use grant and the write it covers', () => {
  it('is spent when the write commits', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create')
    await guard(session, 'withdrawal:create')
    const [grant] = await grantsOf(session)
    expect(grant.consumedAt).toEqual(now)
  })

  it('is not spent when the write rolls back', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create')

    await expect(
      guard(session, 'withdrawal:create', {
        write: async () => {
          throw new Error('the write failed')
        },
      })
    ).rejects.toThrow('the write failed')

    const [grant] = await grantsOf(session)
    expect(grant.consumedAt).toBeNull()
    // So the person can try again without verifying again
    await expect(guard(session, 'withdrawal:create')).resolves.toMatchObject({
      passed: 'grant',
    })
  })

  it('lets exactly one of many concurrent writes through', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create')
    let writes = 0

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        guard(session, 'withdrawal:create', {
          write: async () => {
            writes += 1
            // Hold the transaction open so the others pile up behind it
            await new Promise((resolve) => setTimeout(resolve, 30))
          },
        })
      )
    )

    const passed = results.filter((result) => result.status === 'fulfilled')
    const refused = results.filter(
      (result) =>
        result.status === 'rejected' &&
        result.reason instanceof StepUpRequiredError
    )
    expect(passed).toHaveLength(1)
    expect(refused).toHaveLength(11)
    expect(writes).toBe(1)
  })

  it('hands the grant to the next writer when the first one fails', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create')
    let failures = 0

    // Every writer but the last one to get the grant fails its write
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        guard(session, 'withdrawal:create', {
          write: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20))
            if (failures < 3) {
              failures += 1
              throw new Error('the write failed')
            }
          },
        })
      )
    )

    expect(
      results.filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1)
    expect(failures).toBe(3)
    const [grant] = await grantsOf(session)
    expect(grant.consumedAt).toEqual(now)
  })

  it('uses two grants for two concurrent writes, one each', async () => {
    const session = someone()
    await grantFor(session, 'withdrawal:create', { reference: 'totp:1' })
    await grantFor(session, 'withdrawal:create', { reference: 'totp:2' })

    const first = await guard(session, 'withdrawal:create')
    const second = await guard(session, 'withdrawal:create')
    expect(first.passed === 'grant' && second.passed === 'grant').toBe(true)
    if (first.passed !== 'grant' || second.passed !== 'grant') return
    expect(first.grant.id).not.toBe(second.grant.id)
    await expect(guard(session, 'withdrawal:create')).rejects.toBeInstanceOf(
      StepUpRequiredError
    )
  })
})

describe('issueGrant', () => {
  it('stores the scope, the window and whether it is single use', async () => {
    const session = someone()
    const result = await grantFor(session, 'withdrawal:create')
    expect(result).toMatchObject({
      issued: true,
      grant: {
        userId: session.user.id,
        sessionId: session.id,
        scope: 'withdrawal:create',
        method: 'totp',
        verifiedAt: now,
        expiresAt: later(300),
        singleUse: true,
        consumedAt: null,
      },
    })
  })

  it('counts the window from the verification, not from the request', async () => {
    const session = someone()
    const result = await grantFor(session, 'security:change', {
      verifiedAt: later(-400),
    })
    expect(result).toMatchObject({
      issued: true,
      grant: { expiresAt: later(200) },
    })
  })

  it('refuses evidence whose window has already closed', async () => {
    const session = someone()
    expect(
      await grantFor(session, 'security:change', { verifiedAt: later(-600) })
    ).toEqual({ issued: false, reason: 'stale' })
    expect(await grantsOf(session)).toHaveLength(0)
  })

  it('refuses evidence dated in the future', async () => {
    const session = someone()
    expect(
      await grantFor(session, 'security:change', { verifiedAt: later(120) })
    ).toEqual({ issued: false, reason: 'stale' })
  })

  it('gives one grant per proof: the same code cannot be used twice', async () => {
    const session = someone()
    const first = await grantFor(session, 'withdrawal:create', {
      reference: 'totp:59304201',
    })
    expect(first.issued).toBe(true)

    // Not for the same scope, and not for another one
    expect(
      await grantFor(session, 'withdrawal:create', {
        reference: 'totp:59304201',
      })
    ).toEqual({ issued: false, reason: 'replayed' })
    expect(
      await grantFor(session, 'security:change', {
        reference: 'totp:59304201',
      })
    ).toEqual({ issued: false, reason: 'replayed' })
    expect(await grantsOf(session)).toHaveLength(1)
  })

  it('accepts the same time step from two different users', async () => {
    const reference = 'totp:59304202'
    expect(
      (await grantFor(someone(), 'security:change', { reference })).issued
    ).toBe(true)
    expect(
      (await grantFor(someone(), 'security:change', { reference })).issued
    ).toBe(true)
  })

  it('leaves the transaction usable after a refused replay', async () => {
    const session = someone()
    await grantFor(session, 'security:change', { reference: 'totp:7' })
    await withTx(t.db, async (tx) => {
      const replay = await issueGrant(tx, {
        userId: session.user.id,
        sessionId: session.id,
        scope: 'security:change',
        evidence: { method: 'totp', verifiedAt: now, reference: 'totp:7' },
        now,
      })
      expect(replay).toEqual({ issued: false, reason: 'replayed' })
      // Still works
      await tx.execute(sql`select 1`)
    })
  })
})

describe('redeemGrant', () => {
  it('prefers the grant that lasts longest', async () => {
    const session = someone()
    await grantFor(session, 'security:change', { verifiedAt: later(-300) })
    const longer = await grantFor(session, 'security:change')
    const used = await withTx(t.db, (tx) =>
      redeemGrant(tx, {
        userId: session.user.id,
        sessionId: session.id,
        scope: 'security:change',
        now,
      })
    )
    expect(used?.id).toBe(longer.issued && longer.grant.id)
  })
})

describe('step_up_grants in the database', () => {
  const stored = async (scope: StepUpScope = 'withdrawal:create') => {
    const result = await grantFor(someone(), scope)
    if (!result.issued) throw new Error('expected a grant')
    return result.grant
  }

  it('rejects a longer window', async () => {
    const grant = await stored()
    const error = await pgError(
      t.db
        .update(stepUpGrants)
        .set({ expiresAt: later(86_400) })
        .where(eq(stepUpGrants.id, grant.id))
    )
    expect(error.code).toBe('23001')
    expect(error.message).toMatch(/can only be marked consumed/)
  })

  it('rejects a move to another scope, user or session', async () => {
    const grant = await stored()
    for (const change of [
      { scope: 'security:change' as const },
      { userId: 'someone-else' },
      { sessionId: 'another-session' },
    ]) {
      const error = await pgError(
        t.db
          .update(stepUpGrants)
          .set({ ...change, consumedAt: now })
          .where(eq(stepUpGrants.id, grant.id))
      )
      expect(error.code).toBe('23001')
    }
  })

  it('rejects bringing a spent grant back', async () => {
    const grant = await stored()
    await t.db
      .update(stepUpGrants)
      .set({ consumedAt: now })
      .where(eq(stepUpGrants.id, grant.id))

    for (const consumedAt of [null, later(10)]) {
      const error = await pgError(
        t.db
          .update(stepUpGrants)
          .set({ consumedAt })
          .where(eq(stepUpGrants.id, grant.id))
      )
      expect(error.code).toBe('23001')
      expect(error.message).toMatch(/already consumed/)
    }
  })

  it('rejects spending a grant that is not single use', async () => {
    const grant = await stored('security:change')
    const error = await pgError(
      t.db
        .update(stepUpGrants)
        .set({ consumedAt: now })
        .where(eq(stepUpGrants.id, grant.id))
    )
    expect(error.constraint).toBe('step_up_grants_consumed_check')
  })

  it('rejects a scope or method outside the known lists, and an empty window', async () => {
    const insert = (patch: Record<string, string>) =>
      pgError(
        t.db.execute(sql`
          INSERT INTO step_up_grants
            (user_id, session_id, scope, method, verified_at, expires_at, single_use)
          VALUES ('u', 's', ${patch.scope ?? 'security:change'},
                  ${patch.method ?? 'totp'}, now(),
                  now() + ${patch.window ?? '5 minutes'}::interval, false)
        `)
      )
    expect((await insert({ scope: 'everything' })).constraint).toBe(
      'step_up_grants_scope_check'
    )
    expect((await insert({ method: 'sms' })).constraint).toBe(
      'step_up_grants_method_check'
    )
    expect((await insert({ window: '0 seconds' })).constraint).toBe(
      'step_up_grants_window_check'
    )
  })
})

describe('purgeExpiredGrants', () => {
  it('deletes grants that expired more than a day ago and keeps the rest', async () => {
    const old = someone()
    const recent = someone()
    const live = someone()
    const twoDaysAgo = later(-2 * 86_400)
    await grantFor(old, 'security:change', {
      verifiedAt: twoDaysAgo,
      at: twoDaysAgo,
    })
    await grantFor(recent, 'security:change', {
      verifiedAt: later(-3600),
      at: later(-3600),
    })
    await grantFor(live, 'security:change')

    expect(await purgeExpiredGrants(t.db, now)).toBeGreaterThanOrEqual(1)

    expect(await grantsOf(old)).toHaveLength(0)
    expect(await grantsOf(recent)).toHaveLength(1)
    expect(await grantsOf(live)).toHaveLength(1)
  })
})
