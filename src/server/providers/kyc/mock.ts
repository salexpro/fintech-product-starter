import 'server-only'

import type { Json } from '~domain/shared/json'
import type { DeclineReason } from '~domain/onboarding/application'
import type { SandboxCheckOutcome } from '~domain/onboarding/sandbox'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettlementAt, mockStore, type MockStoreOptions } from '../mock'
import type { KycPort, KycResult } from './port'

/**
 * The mock provider of identity checks.
 *
 * A real provider shows the person a hosted page, takes a document and
 * a selfie, and decides. This one looks at nothing. Its hosted page is
 * a page of this app, /app/onboarding/check/[reference], where a
 * labelled sandbox panel asks the visitor which outcome to play. The
 * mock keeps the pick and gives the result a little later, so the
 * waiting states of the flow are real.
 *
 * It is deterministic: the same pick at the same time gives the same
 * result at the same time. Nothing sleeps. Every answer is worked out
 * from the stored times and the clock it is handed.
 *
 * See docs/providers/kyc.md.
 */

/** How long a check stays open for a pick, as a real session would. */
export const MOCK_KYC_SESSION_MINUTES = 30

/** Where the mock's hosted check lives in this app. */
export const mockCheckPath = (reference: string) =>
  `/app/onboarding/check/${reference}`

/** What the mock remembers about one check. Plain JSON. */
interface MockKycSession {
  [key: string]: Json
  applicationId: string
  customerId: string
  createdAt: string
  expiresAt: string
  /** What the visitor picked, once they have. */
  outcome: SandboxCheckOutcome | null
  pickedAt: string | null
}

/** The reasons the mock declines with. Both are on the product's list. */
const DECLINED: Record<
  'decline_retry' | 'decline_final',
  { reason: DeclineReason; retryAllowed: boolean }
> = {
  decline_retry: { reason: 'DOCUMENT_UNREADABLE', retryAllowed: true },
  decline_final: { reason: 'OUTSIDE_RISK_POLICY', retryAllowed: false },
}

const resultOf = (outcome: SandboxCheckOutcome): KycResult => {
  switch (outcome) {
    case 'approve':
      return { status: 'approved' }
    case 'request_info':
      return { status: 'needs_info', request: 'expected_activity' }
    case 'refer':
      return { status: 'in_review', reason: 'FACE_NOT_MATCHED' }
    case 'decline_retry':
    case 'decline_final':
      return { status: 'rejected', ...DECLINED[outcome] }
    case 'expire':
      return { status: 'expired' }
  }
}

/** A check as the sandbox page shows it. */
export interface MockKycCheck {
  reference: string
  applicationId: string
  customerId: string
  /** `open` takes a pick. `picked` has one. `expired` ran out of time. */
  phase: 'open' | 'picked' | 'expired'
  outcome: SandboxCheckOutcome | null
  /** When the result of the pick can be asked for. */
  resultAt: Date | null
  expiresAt: Date
}

export type MockKycPick =
  | { ok: true; check: MockKycCheck }
  /** There is no such check, or it takes no pick any more. */
  | { ok: false; reason: 'not_found' | 'not_open' }

export interface MockKyc extends KycPort {
  /**
   * The sandbox side of the mock: what its hosted page reads and
   * writes. It is not part of the port, and nothing but that page and
   * the tests call it.
   */
  sandbox: {
    /** The check behind a reference, or null. */
    read(reference: string, now: Date): Promise<MockKycCheck | null>
    /** Records the visitor's pick. The first pick stands. */
    pick(
      reference: string,
      outcome: SandboxCheckOutcome,
      now: Date
    ): Promise<MockKycPick>
  }
}

export function createMockKyc(options: MockStoreOptions = {}): MockKyc {
  const sessions = mockStore<MockKycSession>('kyc', options)

  const checkOf = (
    reference: string,
    data: MockKycSession,
    now: Date
  ): MockKycCheck => {
    const expiresAt = new Date(data.expiresAt)
    const settlement =
      data.outcome !== null && data.pickedAt !== null
        ? mockSettlementAt(new Date(data.pickedAt), now)
        : null
    return {
      reference,
      applicationId: data.applicationId,
      customerId: data.customerId,
      phase: settlement
        ? // A check left to run out has closed once its time is up
          data.outcome === 'expire' && settlement.settled
          ? 'expired'
          : 'picked'
        : now.getTime() >= expiresAt.getTime()
          ? 'expired'
          : 'open',
      outcome: data.outcome,
      resultAt: settlement?.settlesAt ?? null,
      expiresAt,
    }
  }

  return {
    async createSession(input) {
      const expiresAt = new Date(
        input.now.getTime() + MOCK_KYC_SESSION_MINUTES * 60_000
      )
      // A repeated call under one key stores nothing and gets the first
      // session back, as a vendor answers a call it has already taken
      const record = await sessions.create({
        reference: `mock_kyc_${crypto.randomUUID()}`,
        idempotencyKey: input.key,
        data: {
          applicationId: input.applicationId,
          customerId: input.customerId,
          createdAt: input.now.toISOString(),
          expiresAt: expiresAt.toISOString(),
          outcome: null,
          pickedAt: null,
        },
      })
      return {
        reference: record.reference,
        checkUrl: mockCheckPath(record.reference),
        expiresAt: new Date(record.data.expiresAt),
      }
    },

    async getResult(reference, now) {
      const record = await sessions.get(reference)
      if (!record) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'kyc',
          message: `The mock has no check with the reference ${reference}`,
        })
      }
      const { outcome, pickedAt, expiresAt } = record.data
      if (outcome === null || pickedAt === null) {
        // Nobody finished it. It waits for the person until it closes.
        return now.getTime() >= new Date(expiresAt).getTime()
          ? { status: 'expired' }
          : { status: 'pending', waitingFor: 'customer' }
      }
      // Picked. The answer takes a moment, as a real decision does. A
      // check left to run out was never finished: it waits for the
      // person until it closes, so the application never reads it as
      // finished.
      if (mockSettlementAt(new Date(pickedAt), now).settled) {
        return resultOf(outcome)
      }
      return {
        status: 'pending',
        waitingFor: outcome === 'expire' ? 'customer' : 'provider',
      }
    },

    sandbox: {
      async read(reference, now) {
        const record = await sessions.get(reference)
        return record ? checkOf(reference, record.data, now) : null
      },

      async pick(reference, outcome, now) {
        const record = await sessions.get(reference)
        if (!record) return { ok: false, reason: 'not_found' }
        if (checkOf(reference, record.data, now).phase !== 'open') {
          return { ok: false, reason: 'not_open' }
        }
        // The check and the change are one statement, so of two picks
        // at the same moment the first stands and the second is told
        // the check is closed
        const updated = await sessions.updateIf(
          reference,
          { outcome: null },
          { outcome, pickedAt: now.toISOString() }
        )
        if (!updated) return { ok: false, reason: 'not_open' }
        return { ok: true, check: checkOf(reference, updated.data, now) }
      },
    },
  }
}
