import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { OnboardingAnswers } from '~domain/onboarding/answers'
import {
  SANDBOX_CHECK_OUTCOME_CODES,
  type SandboxCheckOutcome,
} from '~domain/onboarding/sandbox'
import { mockProviderRecords } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { ProviderError } from '../errors'
import { mockSettleSeconds } from '../mock'
import { kycProvider, kycSandbox } from './index'
import { createMockKyc, MOCK_KYC_SESSION_MINUTES } from './mock'
import type { KycResult } from './port'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
})

afterAll(() => t.close())

const mock = () => createMockKyc({ db: () => t.db })

const answers: OnboardingAnswers = {
  residenceCountry: 'PT',
  employmentStatus: 'employed',
  sourceOfFunds: 'salary',
  politicallyExposed: false,
  expectedActivity: null,
}

const start = new Date('2026-03-01T10:00:00.000Z')
const later = (from: Date, seconds: number) =>
  new Date(from.getTime() + seconds * 1000)
/** Just past the moment a pick made at `from` has its answer. */
const settled = (from: Date) => later(from, mockSettleSeconds() + 1)

async function openSession(kyc = mock(), now = start) {
  return kyc.createSession({
    key: crypto.randomUUID(),
    applicationId: crypto.randomUUID(),
    customerId: crypto.randomUUID(),
    answers,
    now,
  })
}

describe('the mock identity check: the port', () => {
  it('opens a session with a reference, a page in this app and an end', async () => {
    const session = await openSession()
    expect(session.reference).toMatch(/^mock_kyc_[0-9a-f-]{36}$/)
    expect(session.checkUrl).toBe(`/app/onboarding/check/${session.reference}`)
    expect(session.expiresAt).toEqual(
      later(start, MOCK_KYC_SESSION_MINUTES * 60)
    )
  })

  it('opens one session for one key, however often it is asked', async () => {
    const kyc = mock()
    const input = {
      key: crypto.randomUUID(),
      applicationId: crypto.randomUUID(),
      customerId: crypto.randomUUID(),
      answers,
      now: start,
    }
    const first = await kyc.createSession(input)
    // Asked again later, as a handler that crashed after the call is
    const second = await kyc.createSession({
      ...input,
      now: later(start, 60),
    })
    expect(second).toEqual(first)
    const rows = await t.db
      .select()
      .from(mockProviderRecords)
      .where(
        and(
          eq(mockProviderRecords.kind, 'kyc'),
          eq(mockProviderRecords.idempotencyKey, input.key)
        )
      )
    expect(rows).toHaveLength(1)
  })

  it('waits for the person until they pick, and closes the check when time runs out', async () => {
    const kyc = mock()
    const { reference, expiresAt } = await openSession(kyc)
    expect(await kyc.getResult(reference, start)).toEqual({
      status: 'pending',
      waitingFor: 'customer',
    })
    expect(await kyc.getResult(reference, later(expiresAt, -1))).toEqual({
      status: 'pending',
      waitingFor: 'customer',
    })
    expect(await kyc.getResult(reference, expiresAt)).toEqual({
      status: 'expired',
    })
  })

  const results: Record<SandboxCheckOutcome, KycResult> = {
    approve: { status: 'approved' },
    request_info: { status: 'needs_info', request: 'expected_activity' },
    refer: { status: 'in_review', reason: 'FACE_NOT_MATCHED' },
    decline_retry: {
      status: 'rejected',
      reason: 'DOCUMENT_UNREADABLE',
      retryAllowed: true,
    },
    decline_final: {
      status: 'rejected',
      reason: 'OUTSIDE_RISK_POLICY',
      retryAllowed: false,
    },
    expire: { status: 'expired' },
  }

  it('has a result for every outcome the sandbox offers', () => {
    expect(Object.keys(results).sort()).toEqual(
      [...SANDBOX_CHECK_OUTCOME_CODES].sort()
    )
  })

  it.each(SANDBOX_CHECK_OUTCOME_CODES)(
    'answers a pick of %s a little later, and the same every time after',
    async (outcome) => {
      const kyc = mock()
      const { reference } = await openSession(kyc)
      const pickedAt = later(start, 30)
      await kyc.sandbox.pick(reference, outcome, pickedAt)

      // The person is done, and the provider is deciding. Except when
      // the pick is to let it run out: then nobody finished it.
      expect(await kyc.getResult(reference, pickedAt)).toEqual({
        status: 'pending',
        waitingFor: outcome === 'expire' ? 'customer' : 'provider',
      })
      const answer = settled(pickedAt)
      expect(await kyc.getResult(reference, answer)).toEqual(results[outcome])
      expect(await kyc.getResult(reference, later(answer, 3600))).toEqual(
        results[outcome]
      )
    }
  )

  it('refuses a reference it never gave out, and says trying again will not help', async () => {
    const error = await mock()
      .getResult('mock_kyc_unknown', start)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'PROVIDER_INVALID_REQUEST',
      retryable: false,
      provider: 'kyc',
    })
  })
})

describe('the mock identity check: its sandbox page', () => {
  it('reads a check as open, then as picked with the time of its answer', async () => {
    const kyc = mock()
    const session = await openSession(kyc)
    expect(await kyc.sandbox.read(session.reference, start)).toMatchObject({
      reference: session.reference,
      phase: 'open',
      outcome: null,
      resultAt: null,
      expiresAt: session.expiresAt,
    })

    const pickedAt = later(start, 10)
    const pick = await kyc.sandbox.pick(session.reference, 'refer', pickedAt)
    expect(pick).toMatchObject({
      ok: true,
      check: {
        phase: 'picked',
        outcome: 'refer',
        resultAt: later(pickedAt, mockSettleSeconds()),
      },
    })
    expect(await kyc.sandbox.read(session.reference, pickedAt)).toMatchObject({
      phase: 'picked',
      outcome: 'refer',
    })
  })

  it('reads a check left to run out as closed once its time is up', async () => {
    const kyc = mock()
    const { reference } = await openSession(kyc)
    await kyc.sandbox.pick(reference, 'expire', start)
    expect(await kyc.sandbox.read(reference, start)).toMatchObject({
      phase: 'picked',
      outcome: 'expire',
    })
    expect(await kyc.sandbox.read(reference, settled(start))).toMatchObject({
      phase: 'expired',
      outcome: 'expire',
    })
  })

  it('keeps the first pick', async () => {
    const kyc = mock()
    const { reference } = await openSession(kyc)
    await kyc.sandbox.pick(reference, 'approve', start)
    expect(
      await kyc.sandbox.pick(reference, 'decline_final', later(start, 1))
    ).toEqual({ ok: false, reason: 'not_open' })
    expect(await kyc.getResult(reference, settled(start))).toEqual({
      status: 'approved',
    })
  })

  it('keeps one of two picks made at the same moment, every time', async () => {
    const kyc = mock()
    // Warm the pool, so the two picks reach the database together and
    // not one connection after the other
    await Promise.all(
      Array.from({ length: 10 }, () => t.db.execute(sql`SELECT 1`))
    )
    for (let round = 0; round < 15; round += 1) {
      const { reference } = await openSession(kyc)
      const picks = await Promise.all([
        kyc.sandbox.pick(reference, 'approve', start),
        kyc.sandbox.pick(reference, 'decline_final', start),
      ])
      const kept = picks.filter((pick) => pick.ok)
      expect(kept, `round ${round}`).toHaveLength(1)
      expect(picks.filter((pick) => !pick.ok)).toEqual([
        { ok: false, reason: 'not_open' },
      ])
      const { outcome } = (await kyc.sandbox.read(reference, start))!
      expect(kept[0].ok && kept[0].check.outcome).toBe(outcome)
    }
  })

  it('takes no pick once the check has closed', async () => {
    const kyc = mock()
    const { reference, expiresAt } = await openSession(kyc)
    expect(await kyc.sandbox.read(reference, expiresAt)).toMatchObject({
      phase: 'expired',
    })
    expect(await kyc.sandbox.pick(reference, 'approve', expiresAt)).toEqual({
      ok: false,
      reason: 'not_open',
    })
  })

  it('knows nothing of a reference it never gave out', async () => {
    const kyc = mock()
    expect(await kyc.sandbox.read('mock_kyc_unknown', start)).toBeNull()
    expect(
      await kyc.sandbox.pick('mock_kyc_unknown', 'approve', start)
    ).toEqual({ ok: false, reason: 'not_found' })
  })
})

describe('kycProvider', () => {
  it('is the mock by default, with its sandbox page', () => {
    expect(kycProvider.selected()).toBe('mock')
    expect(kycSandbox()).not.toBeNull()
  })

  it('has no sandbox page when another adapter is selected', () => {
    // As a real adapter would be, by KYC_PROVIDER
    expect(kycSandbox('elsewhere')).toBeNull()
  })
})
