import { and, eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  HOLD_AGGREGATE,
  type HoldAction,
  type HoldNote,
} from '~domain/compliance/holds'
import { SCREENING_REVIEW_LIMITS } from '~domain/compliance/rules'
import {
  screeningEvent,
  screeningEventKey,
  screeningEventPayload,
  type ScreeningDecision,
  type ScreeningRequest,
  type ScreeningResolution,
} from '~domain/compliance/screening'
import { InvalidTransitionError } from '~domain/shared/state-machine'
import { withTx } from '~server/db/client'
import {
  auditLog,
  mockProviderRecords,
  outboxEvents,
  screeningHolds,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { eventIdFor } from '~server/outbox/event-id'
import {
  isRetryable,
  PROVIDER_ERROR_CODES,
  ProviderError,
} from '~server/providers/errors'
import { providerKey } from '~server/providers/key'
import { screeningProvider } from '~server/providers/screening'
import { createMockScreening } from '~server/providers/screening/mock'
import type { ScreeningPort } from '~server/providers/screening/port'
import { timelineOf } from '~server/transitions/record'
import { pgError } from '~test/setup/pg-error'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { openTestHold } from '~test/setup/test-hold'

import { screeningProviderKey } from './check'
import {
  decideHold,
  findHold,
  HoldAlreadyDecidedError,
  lockHold,
  openHold,
} from './holds'
import { screen, type ScreeningContext } from './screening'

// The real check behind `screen`, on a real Postgres, with the mock
// screening provider. The subject is a transfer with a random id:
// there is no transfers table here, and a hold needs none.

let t: TestDb
let customerId: string

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  // The mock provider keeps its checks through the app's own pool
  setRouteRuntime({ databaseConfigured: true, db: t.db })
  customerId = (await createTestCustomer(t)).id
})

afterEach(() => screeningProvider.override(undefined))

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const context: ScreeningContext = {
  actor: { type: 'user', id: 'user_jordan' },
  requestId: 'req_screening_1',
}

/** A withdrawal nothing objects to, for a new transfer each time. */
const requestOf = (
  patch: Partial<ScreeningRequest> = {}
): ScreeningRequest => ({
  subject: { type: 'transfer', id: crypto.randomUUID() },
  customerId,
  direction: 'out',
  asset: 'USD',
  amount: 120_50n,
  counterparty: { kind: 'bank_account', reference: '9900004321' },
  ...patch,
})

const screenIt = (request: ScreeningRequest, by = context) =>
  withTx(t.db, (tx) => screen(tx, request, by))

const holdsOf = (request: ScreeningRequest) =>
  t.db
    .select()
    .from(screeningHolds)
    .where(
      and(
        eq(screeningHolds.subjectType, request.subject.type),
        eq(screeningHolds.subjectId, request.subject.id)
      )
    )

const auditOf = (holdId: string) =>
  t.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, 'screening_hold'),
        eq(auditLog.entityId, holdId)
      )
    )
    .orderBy(auditLog.id)

const eventsOf = (request: ScreeningRequest) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, request.subject.type),
        eq(outboxEvents.aggregateId, request.subject.id)
      )
    )

/**
 * The event a decision has to append, built by the seam itself. The
 * tests never write its type or its payload by hand, so they follow
 * the seam when it changes.
 */
const decisionEvent = (
  request: ScreeningRequest,
  holdId: string,
  resolution: ScreeningResolution
) => screeningEvent({ subject: request.subject, holdId, resolution })

const providerChecksOf = (request: ScreeningRequest) =>
  t.db
    .select()
    .from(mockProviderRecords)
    .where(
      and(
        eq(mockProviderRecords.kind, 'screening'),
        eq(
          mockProviderRecords.idempotencyKey,
          screeningProviderKey(request.subject)
        )
      )
    )

/** Decides a hold the way a route does, without the route. */
const decide = (
  holdId: string,
  action: 'release' | 'reject',
  actorId = 'user_riley'
) =>
  withTx(t.db, async (tx) => {
    const hold = await lockHold(tx, holdId)
    return decideHold(tx, {
      hold: hold!,
      action,
      note: action === 'reject' ? 'SUSPECTED_FRAUD' : 'KNOWN_COUNTERPARTY',
      actorId,
      at: new Date('2026-03-02T09:30:00.000Z'),
      requestId: 'req_decision_1',
    })
  })

const holdOf = (decision: ScreeningDecision) => {
  if (decision.outcome !== 'hold') throw new Error('Expected a hold')
  return decision
}

/** A provider that fails every call the same way. */
const failingWith = (error: unknown): ScreeningPort => ({
  screen: vi.fn(async () => {
    throw error
  }),
})

describe('a request nothing objects to', () => {
  it('is clear, and opens no hold', async () => {
    const request = requestOf()

    expect(await screenIt(request)).toEqual({ outcome: 'clear' })

    expect(await holdsOf(request)).toEqual([])
    expect(await eventsOf(request)).toEqual([])
    // The provider was asked, once, under the key of the subject
    const checks = await providerChecksOf(request)
    expect(checks).toHaveLength(1)
    expect(checks[0].data).toMatchObject({
      subjectType: 'transfer',
      subjectId: request.subject.id,
      asset: 'USD',
      amount: '120.50',
      outcome: 'clear',
    })
  })

  it('is clear without a counterparty, and in the other direction', async () => {
    expect(
      await screenIt(requestOf({ counterparty: null, direction: 'in' }))
    ).toEqual({ outcome: 'clear' })
  })

  it('is clear at exactly the review limit', async () => {
    expect(
      await screenIt(requestOf({ amount: SCREENING_REVIEW_LIMITS.USD }))
    ).toEqual({ outcome: 'clear' })
  })
})

describe('a request the provider flags', () => {
  it('opens one hold, with the facts of the request and the reason', async () => {
    // Minor units that end in 66: the magic amount of the mock
    const request = requestOf({ amount: 250_66n })

    const decision = holdOf(await screenIt(request))
    expect(decision).toEqual({
      outcome: 'hold',
      holdId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      reason: 'SCREENING_PROVIDER_REVIEW',
    })

    const [check] = await providerChecksOf(request)
    const holds = await holdsOf(request)
    expect(holds).toHaveLength(1)
    expect(holds[0]).toMatchObject({
      id: decision.holdId,
      subjectType: 'transfer',
      subjectId: request.subject.id,
      customerId,
      state: 'open',
      reason: 'SCREENING_PROVIDER_REVIEW',
      providerReference: check.reference,
      direction: 'out',
      asset: 'USD',
      amount: 250_66n,
      counterpartyKind: 'bank_account',
      // Masked: the whole reference stays with the flow
      counterpartyReference: '****4321',
      details: { provider: { matched: 'magic_amount' } },
      decidedBy: null,
      decidedAt: null,
      note: null,
      version: 1,
    })
    expect(check.reference).toMatch(/^mock_scr_/)
  })

  it('records the move and writes an audit row, from whoever set it in motion', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))

    const moves = await timelineOf(t.db, HOLD_AGGREGATE, holdId)
    expect(moves).toHaveLength(1)
    expect(moves[0]).toMatchObject({
      fromState: null,
      toState: 'open',
      reason: 'SCREENING_PROVIDER_REVIEW',
      detail: { subject: { type: 'transfer', id: request.subject.id } },
      actorType: 'user',
      actorId: 'user_jordan',
      requestId: 'req_screening_1',
    })

    const audit = await auditOf(holdId)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      action: 'compliance.hold.opened',
      severity: 'medium',
      trigger: 'system',
      actorType: 'user',
      actorId: 'user_jordan',
      requestId: 'req_screening_1',
      before: null,
      after: {
        state: 'open',
        reason: 'SCREENING_PROVIDER_REVIEW',
        subject: { type: 'transfer', id: request.subject.id },
        customerId,
        direction: 'out',
        asset: 'USD',
        amount: '250.66',
      },
    })
    // Not even the masked counterparty goes into the log
    expect(JSON.stringify(audit[0].after)).not.toContain('4321')
  })

  it('finds that hold on a repeat call, and opens no second one', async () => {
    const request = requestOf({ amount: 250_66n })
    const first = holdOf(await screenIt(request))

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await screenIt(request)).toEqual(first)
    }

    expect(await holdsOf(request)).toHaveLength(1)
    expect(await timelineOf(t.db, HOLD_AGGREGATE, first.holdId)).toHaveLength(1)
    expect(await auditOf(first.holdId)).toHaveLength(1)
    // And the provider was not asked again for a subject that is held
    expect(await providerChecksOf(request)).toHaveLength(1)
  })

  it('holds a watched counterparty, and says which list entry matched', async () => {
    const request = requestOf({
      asset: 'ACUSD',
      amount: 40_000000n,
      counterparty: {
        kind: 'chain_address',
        reference: '0xBAD0000000000000000000000000000000000001',
      },
    })

    const { holdId, reason } = holdOf(await screenIt(request))

    expect(reason).toBe('SCREENING_COUNTERPARTY_WATCHED')
    expect(await findHold(t.db, holdId)).toMatchObject({
      asset: 'ACUSD',
      amount: 40_000000n,
      counterpartyKind: 'chain_address',
      counterpartyReference: '0xBaD0...0001',
      details: {
        provider: {
          matched: 'counterparty',
          listedAs: 'Example Giveaway',
          list: 'fraud_reports',
        },
      },
    })
  })

  it.each([
    ['free text', 'Possible match: Demo list entry 7 (score 0.87)'],
    ['a code it does not list', 'SCREENING_PEP_MATCH'],
  ])(
    'holds for a review with a reason given as %s, kept for ops only',
    async (_, said) => {
      // A real provider can send any text. Stored as it is, it would
      // fail the reason-code CHECK and roll the handler back for good.
      screeningProvider.override({
        screen: vi.fn(async () => ({
          outcome: 'review' as const,
          reason: said as 'SCREENING_PROVIDER_REVIEW',
          reference: 'ref_free_text',
          details: { score: 87 },
        })),
      })
      const request = requestOf()

      const { holdId, reason } = holdOf(await screenIt(request))

      expect(reason).toBe('SCREENING_PROVIDER_REVIEW')
      expect(await findHold(t.db, holdId)).toMatchObject({
        reason: 'SCREENING_PROVIDER_REVIEW',
        providerReference: 'ref_free_text',
        details: { provider: { score: 87, providerReason: said } },
      })
      const [move] = await timelineOf(t.db, HOLD_AGGREGATE, holdId)
      expect(move.reason).toBe('SCREENING_PROVIDER_REVIEW')
    }
  )

  it('keeps no secret a provider puts in its details', async () => {
    screeningProvider.override({
      screen: vi.fn<ScreeningPort['screen']>(async () => ({
        outcome: 'review',
        reason: 'SCREENING_PROVIDER_REVIEW',
        reference: 'ref_1',
        details: { score: 87, apiKey: 'sk_live_should_not_be_kept' },
      })),
    })
    const { holdId } = holdOf(await screenIt(requestOf()))

    const hold = await findHold(t.db, holdId)
    expect(hold?.details).toEqual({
      provider: { score: 87, apiKey: '[redacted]' },
    })
  })

  it('opens the hold with the record it holds, or not at all', async () => {
    const request = requestOf({ amount: 250_66n })
    let holdId = ''

    await expect(
      withTx(t.db, async (tx) => {
        holdId = holdOf(await screen(tx, request, context)).holdId
        throw new Error('the transfer could not be saved')
      })
    ).rejects.toThrow('the transfer could not be saved')

    expect(await holdsOf(request)).toEqual([])
    expect(await timelineOf(t.db, HOLD_AGGREGATE, holdId)).toEqual([])
    expect(await auditOf(holdId)).toEqual([])
    // The provider took the call all the same, as a vendor would. The
    // retry meets its first answer under the same key.
    const retried = holdOf(await screenIt(request))
    expect(await providerChecksOf(request)).toHaveLength(1)
    expect(await findHold(t.db, retried.holdId)).toMatchObject({
      providerReference: (await providerChecksOf(request))[0].reference,
    })
  })
})

describe('the house rules', () => {
  it('hold an amount over the review limit, and the provider is asked all the same', async () => {
    const provider: ScreeningPort = {
      screen: vi.fn<ScreeningPort['screen']>(async () => ({
        outcome: 'clear',
        reference: 'ref_clear',
      })),
    }
    screeningProvider.override(provider)
    const request = requestOf({ amount: SCREENING_REVIEW_LIMITS.USD + 1n })

    const { holdId, reason } = holdOf(await screenIt(request))

    expect(reason).toBe('SCREENING_AMOUNT_LIMIT')
    expect(provider.screen).toHaveBeenCalledTimes(1)
    expect(provider.screen).toHaveBeenCalledWith(
      expect.objectContaining({
        key: screeningProviderKey(request.subject),
        amount: 5_000_01n,
      })
    )
    expect(await findHold(t.db, holdId)).toMatchObject({
      reason: 'SCREENING_AMOUNT_LIMIT',
      providerReference: 'ref_clear',
      amount: 5_000_01n,
      // Both findings: the rule, and that the provider found nothing
      details: {
        rule: 'review_limit',
        limit: '5000.00',
        provider: { outcome: 'clear' },
      },
    })
  })

  it('never stand in for the provider: a watched account over the limit is held as watched', async () => {
    // The case of the review: a withdrawal of 20,000.00 to a watched
    // account was held for the amount alone and never screened
    const request = requestOf({
      amount: 20_000_00n,
      counterparty: { kind: 'bank_account', reference: '9900000001' },
    })

    const { holdId, reason } = holdOf(await screenIt(request))

    expect(reason).toBe('SCREENING_COUNTERPARTY_WATCHED')
    const checks = await providerChecksOf(request)
    expect(checks).toHaveLength(1)
    expect(await findHold(t.db, holdId)).toMatchObject({
      reason: 'SCREENING_COUNTERPARTY_WATCHED',
      providerReference: checks[0].reference,
      details: {
        rule: 'review_limit',
        limit: '5000.00',
        provider: {
          matched: 'counterparty',
          listedAs: 'Example Imports',
          list: 'sanctions',
        },
      },
    })
  })

  it('give way to the reason of the provider when both apply, and keep both findings', async () => {
    // Over the limit and a magic amount at once
    const request = requestOf({ amount: 20_000_66n })

    const { holdId, reason } = holdOf(await screenIt(request))

    expect(reason).toBe('SCREENING_PROVIDER_REVIEW')
    expect(await providerChecksOf(request)).toHaveLength(1)
    expect((await findHold(t.db, holdId))?.details).toEqual({
      rule: 'review_limit',
      limit: '5000.00',
      provider: { matched: 'magic_amount' },
    })
  })

  it('open one hold, which a release clears with no second call to the provider', async () => {
    const request = requestOf({
      amount: 20_000_00n,
      counterparty: { kind: 'bank_account', reference: '9900000001' },
    })
    const { holdId } = holdOf(await screenIt(request))
    await decide(holdId, 'release')

    expect(await screenIt(request)).toEqual({ outcome: 'clear' })
    expect(await holdsOf(request)).toHaveLength(1)
    // Screened once, before the hold, which is what the person decided on
    expect(await providerChecksOf(request)).toHaveLength(1)
  })

  it('do not clear or hold an amount over the limit while the provider is down', async () => {
    const down = new ProviderError({
      code: PROVIDER_ERROR_CODES.unavailable,
      retryable: true,
      provider: 'screening',
    })
    screeningProvider.override(failingWith(down))
    const request = requestOf({ amount: 50_000_00n })

    await expect(screenIt(request)).rejects.toBe(down)

    expect(await holdsOf(request)).toEqual([])
    expect(await eventsOf(request)).toEqual([])
  })

  it('hold an amount over the limit as unscreened when the provider will never answer', async () => {
    screeningProvider.override(
      failingWith(
        new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'screening',
          message: 'The asset is not supported',
        })
      )
    )
    const request = requestOf({ amount: 50_000_00n })

    const { holdId, reason } = holdOf(await screenIt(request))

    // Nothing was screened: that is what the person has to know first
    expect(reason).toBe('SCREENING_CHECK_FAILED')
    expect(await findHold(t.db, holdId)).toMatchObject({
      providerReference: null,
      details: {
        rule: 'review_limit',
        limit: '5000.00',
        provider: {
          error: 'PROVIDER_INVALID_REQUEST',
          message: 'The asset is not supported',
        },
      },
    })
  })
})

describe('concurrent calls for one subject', () => {
  it('open one hold, and all get it', async () => {
    const request = requestOf({ amount: 77_66n })

    const decisions = await Promise.all(
      Array.from({ length: 8 }, () => screenIt(request))
    )

    const [first] = decisions
    expect(first.outcome).toBe('hold')
    for (const decision of decisions) expect(decision).toEqual(first)
    expect(await holdsOf(request)).toHaveLength(1)
    expect(
      await timelineOf(t.db, HOLD_AGGREGATE, holdOf(first).holdId)
    ).toHaveLength(1)
    expect(await auditOf(holdOf(first).holdId)).toHaveLength(1)
    expect(await providerChecksOf(request)).toHaveLength(1)
  })

  it('open one hold by a house rule too', async () => {
    const request = requestOf({ amount: 50_000_00n })
    const decisions = await Promise.all(
      Array.from({ length: 8 }, () => screenIt(request))
    )
    expect(new Set(decisions.map((d) => holdOf(d).holdId)).size).toBe(1)
    expect(await holdsOf(request)).toHaveLength(1)
  })

  it('do not wait on each other across subjects', async () => {
    const requests = Array.from({ length: 6 }, () =>
      requestOf({ amount: 31_66n })
    )
    const decisions = await Promise.all(requests.map((r) => screenIt(r)))
    expect(new Set(decisions.map((d) => holdOf(d).holdId)).size).toBe(6)
  })
})

describe('when the provider cannot answer', () => {
  it('throws an outage on, so the caller is retried and nothing is cleared', async () => {
    const down = new ProviderError({
      code: PROVIDER_ERROR_CODES.unavailable,
      retryable: true,
      provider: 'screening',
      message: 'The screening service is down',
    })
    screeningProvider.override(failingWith(down))
    const request = requestOf()

    const attempt = screenIt(request)
    await expect(attempt).rejects.toBe(down)
    expect(isRetryable(await attempt.catch((error: unknown) => error))).toBe(
      true
    )

    // Not cleared, not held: the question is still open
    expect(await holdsOf(request)).toEqual([])
    expect(await eventsOf(request)).toEqual([])
  })

  it.each([
    [
      'a timeout',
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    ],
    [
      'a connection that was refused',
      Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    ],
    ['an error nobody recognises', new Error('unexpected token <')],
  ])('throws %s on as well', async (_, error) => {
    screeningProvider.override(failingWith(error))
    const request = requestOf()

    await expect(screenIt(request)).rejects.toBe(error)
    expect(isRetryable(error)).toBe(true)
    expect(await holdsOf(request)).toEqual([])
  })

  it('reaches the check the provider took on a call that timed out, on the next try', async () => {
    // The provider takes the call and keeps the check under its key,
    // then never answers. The retry, under the same key, gets that
    // check back: one outside call, and its reference on the hold.
    const mock = createMockScreening()
    let calls = 0
    screeningProvider.override({
      screen: async (request) => {
        calls += 1
        const answer = mock.screen(request)
        if (calls > 1) return answer
        await answer
        return new Promise(() => {})
      },
    })
    const request = requestOf({ amount: 250_66n })

    await expect(screenIt(request)).rejects.toMatchObject({
      code: 'PROVIDER_TIMEOUT',
    })
    const { holdId } = holdOf(await screenIt(request))

    expect(calls).toBe(2)
    const checks = await providerChecksOf(request)
    expect(checks).toHaveLength(1)
    expect((await findHold(t.db, holdId))?.providerReference).toBe(
      checks[0].reference
    )
  })

  it('gives up on a provider that hangs, and lets go of the subject', async () => {
    let signal: AbortSignal | undefined
    screeningProvider.override({
      screen: vi.fn<ScreeningPort['screen']>((request) => {
        signal = request.signal
        // Never answers, and does not listen to the signal either
        return new Promise(() => {})
      }),
    })
    const request = requestOf({ amount: 50_000_00n })

    const error = await screenIt(request).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ code: 'PROVIDER_TIMEOUT', retryable: true })
    expect(isRetryable(error)).toBe(true)
    expect(signal?.aborted).toBe(true)
    expect(await holdsOf(request)).toEqual([])
    // The transaction ended with the call, so the next attempt for the
    // subject does not wait behind it
    screeningProvider.override(undefined)
    expect(holdOf(await screenIt(request)).reason).toBe(
      'SCREENING_AMOUNT_LIMIT'
    )
  })

  it('screens the same subject once the provider is back', async () => {
    const request = requestOf({ amount: 18_66n })
    screeningProvider.override(
      failingWith(
        new ProviderError({
          code: PROVIDER_ERROR_CODES.timeout,
          retryable: true,
        })
      )
    )
    await expect(screenIt(request)).rejects.toBeInstanceOf(ProviderError)

    screeningProvider.override(undefined)
    expect(holdOf(await screenIt(request)).reason).toBe(
      'SCREENING_PROVIDER_REVIEW'
    )
    expect(await holdsOf(request)).toHaveLength(1)
  })

  it('holds for a person when the provider will never answer this request', async () => {
    screeningProvider.override(
      failingWith(
        new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'screening',
          message: 'The asset is not supported',
        })
      )
    )
    const request = requestOf()

    const { holdId, reason } = holdOf(await screenIt(request))

    expect(reason).toBe('SCREENING_CHECK_FAILED')
    expect(await findHold(t.db, holdId)).toMatchObject({
      state: 'open',
      providerReference: null,
      details: {
        provider: {
          error: 'PROVIDER_INVALID_REQUEST',
          message: 'The asset is not supported',
        },
      },
    })
  })
})

describe('the key the provider is called under', () => {
  it('names the step and the subject, through providerKey', () => {
    const subject = { type: 'transfer' as const, id: crypto.randomUUID() }
    expect(screeningProviderKey(subject)).toBe(
      providerKey('screening', 'transfer', subject.id)
    )
    expect(screeningProviderKey(subject)).toBe(
      `screening:transfer:${subject.id}`
    )
    // A colon in an id would let two subjects share a key
    expect(() => screeningProviderKey({ type: 'transfer', id: 'a:b' })).toThrow(
      RangeError
    )
  })

  it('makes one outside call for a screening run again under another event', async () => {
    const request = requestOf()

    // The handler of the first event asks, then fails later and rolls
    // back. The next event screens the same subject again.
    await expect(
      withTx(t.db, async (tx) => {
        await screen(tx, request, { ...context, requestId: 'req_event_1' })
        throw new Error('the handler failed after screening')
      })
    ).rejects.toThrow('the handler failed after screening')
    expect(
      await screenIt(request, { ...context, requestId: 'req_event_2' })
    ).toEqual({ outcome: 'clear' })

    expect(await providerChecksOf(request)).toHaveLength(1)
  })
})

describe('a subject whose hold was decided', () => {
  it('is clear on the next call once the hold was released', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))

    await decide(holdId, 'release')

    expect(await screenIt(request)).toEqual({ outcome: 'clear' })
    expect(await screenIt(request)).toEqual({ outcome: 'clear' })
    // The released hold is the only one there ever was
    const holds = await holdsOf(request)
    expect(holds).toHaveLength(1)
    expect(holds[0].state).toBe('released')
  })

  it('stays held under the same hold once it was rejected', async () => {
    const request = requestOf({ amount: 250_66n })
    const first = holdOf(await screenIt(request))

    await decide(first.holdId, 'reject')

    expect(await screenIt(request)).toEqual(first)
    const holds = await holdsOf(request)
    expect(holds).toHaveLength(1)
    expect(holds[0].state).toBe('rejected')
  })

  it('is not handed to the provider again', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))
    await decide(holdId, 'release')

    const provider = failingWith(new Error('must not be called'))
    screeningProvider.override(provider)

    expect(await screenIt(request)).toEqual({ outcome: 'clear' })
    expect(provider.screen).not.toHaveBeenCalled()
  })
})

describe('decideHold', () => {
  it('releases: the state, who and when, the move, the audit row and one event', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))

    const decided = await decide(holdId, 'release', 'user_riley')

    expect(decided).toMatchObject({
      id: holdId,
      state: 'released',
      decidedBy: 'user_riley',
      decidedAt: new Date('2026-03-02T09:30:00.000Z'),
      note: 'KNOWN_COUNTERPARTY',
      version: 2,
    })
    expect(await findHold(t.db, holdId)).toEqual(decided)

    const moves = await timelineOf(t.db, HOLD_AGGREGATE, holdId)
    expect(moves.map((move) => [move.fromState, move.toState])).toEqual([
      [null, 'open'],
      ['open', 'released'],
    ])
    expect(moves[1]).toMatchObject({
      reason: 'KNOWN_COUNTERPARTY',
      actorType: 'operator',
      actorId: 'user_riley',
      requestId: 'req_decision_1',
    })

    const audit = await auditOf(holdId)
    expect(audit.map((row) => row.action)).toEqual([
      'compliance.hold.opened',
      'compliance.hold.released',
    ])
    expect(audit[1]).toMatchObject({
      severity: 'high',
      trigger: 'api',
      actorType: 'operator',
      actorId: 'user_riley',
      requestId: 'req_decision_1',
      before: { state: 'open', version: 1 },
      after: {
        state: 'released',
        version: 2,
        note: 'KNOWN_COUNTERPARTY',
        subject: { type: 'transfer', id: request.subject.id },
        amount: '250.66',
      },
    })

    // Exactly one event, on the aggregate of the subject, keyed by the
    // hold, and the one the seam builds for a release
    const expected = decisionEvent(request, holdId, 'released')
    expect(expected.key).toBe(screeningEventKey(holdId))
    const events = await eventsOf(request)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: expected.type,
      aggregateType: request.subject.type,
      aggregateId: request.subject.id,
      payload: expected.payload,
      status: 'pending',
      eventId: eventIdFor(expected),
    })
    expect(events[0].type).toBe('transfer.screening.decided')
    expect(screeningEventPayload(events[0].payload)).toEqual({
      holdId,
      resolution: 'released',
    })
  })

  it('rejects: the note is kept, and is the reason of the move', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))

    const decided = await decide(holdId, 'reject')

    expect(decided).toMatchObject({
      state: 'rejected',
      note: 'SUSPECTED_FRAUD',
      version: 2,
    })
    const moves = await timelineOf(t.db, HOLD_AGGREGATE, holdId)
    expect(moves[1]).toMatchObject({
      fromState: 'open',
      toState: 'rejected',
      reason: 'SUSPECTED_FRAUD',
    })
    const audit = await auditOf(holdId)
    expect(audit[1]).toMatchObject({
      action: 'compliance.hold.rejected',
      severity: 'high',
      after: { state: 'rejected', note: 'SUSPECTED_FRAUD' },
    })
    const expected = decisionEvent(request, holdId, 'rejected')
    const events = await eventsOf(request)
    expect(events).toHaveLength(1)
    // The type and the payload together say which way it went
    expect(events[0]).toMatchObject({
      type: expected.type,
      payload: expected.payload,
      eventId: eventIdFor(expected),
    })
    const released = decisionEvent(request, holdId, 'released')
    expect([events[0].type, events[0].payload]).not.toEqual([
      released.type,
      released.payload,
    ])
    expect(events[0].type).toBe('transfer.screening.decided')
    expect(screeningEventPayload(events[0].payload)).toEqual({
      holdId,
      resolution: 'rejected',
    })
  })

  it('refuses a second decision, whichever way, and changes nothing', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))
    const first = await decide(holdId, 'release')

    for (const action of ['release', 'reject'] as const) {
      await expect(
        decide(holdId, action, 'user_morgan')
      ).rejects.toBeInstanceOf(InvalidTransitionError)
    }

    expect(await findHold(t.db, holdId)).toEqual(first)
    expect(await timelineOf(t.db, HOLD_AGGREGATE, holdId)).toHaveLength(2)
    expect(await auditOf(holdId)).toHaveLength(2)
    expect(await eventsOf(request)).toHaveLength(1)
  })

  it('takes an event the outbox has for the hold as decided, and keeps nothing', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))
    // The one event of this hold is stored already, while its row
    // still says open
    await append(t.db, decisionEvent(request, holdId, 'rejected'))
    const before = await findHold(t.db, holdId)

    await expect(decide(holdId, 'release')).rejects.toBeInstanceOf(
      HoldAlreadyDecidedError
    )

    expect(await findHold(t.db, holdId)).toEqual(before)
    expect(await timelineOf(t.db, HOLD_AGGREGATE, holdId)).toHaveLength(1)
    expect(await auditOf(holdId)).toHaveLength(1)
    const events = await eventsOf(request)
    expect(events).toHaveLength(1)
    expect(screeningEventPayload(events[0].payload).resolution).toBe('rejected')
  })

  it('lets one of two decisions made at the same moment through', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))

    const results = await Promise.allSettled([
      decide(holdId, 'release', 'user_riley'),
      decide(holdId, 'reject', 'user_morgan'),
    ])

    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    const lost = results.find((result) => result.status === 'rejected')
    expect((lost as PromiseRejectedResult).reason).toBeInstanceOf(
      InvalidTransitionError
    )
    expect(await timelineOf(t.db, HOLD_AGGREGATE, holdId)).toHaveLength(2)
    // One decision, so one event: the one of the decision that won
    const decided = await findHold(t.db, holdId)
    const expected = decisionEvent(
      request,
      holdId,
      decided!.state === 'released' ? 'released' : 'rejected'
    )
    const events = await eventsOf(request)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: expected.type,
      payload: expected.payload,
      eventId: eventIdFor(expected),
    })
  })

  it('wants a note from the list of the decision', async () => {
    const hold = await openTestHold(t, { customerId })
    const attempt = (action: HoldAction, note: HoldNote | null) =>
      withTx(t.db, async (tx) =>
        decideHold(tx, {
          hold: (await lockHold(tx, hold.id))!,
          action,
          note,
          actorId: 'user_riley',
          at: new Date(),
        })
      )

    const refused: [HoldAction, HoldNote | null][] = [
      ['reject', null],
      ['release', null],
      ['release', 'OUTSIDE_POLICY'],
      ['reject', 'KNOWN_COUNTERPARTY'],
      ['reject', 'CONFIRMED_MATCH'],
    ]
    for (const [action, note] of refused) {
      await expect(attempt(action, note), `${action} ${note}`).rejects.toThrow(
        RangeError
      )
    }
    expect((await findHold(t.db, hold.id))?.state).toBe('open')
  })

  it('takes none for a release asked of a second person before one was needed', async () => {
    const hold = await openTestHold(t, { customerId })
    const approved = {
      approvalId: 'c5a1e0d2-0000-4000-8000-000000000001',
      requestedBy: 'user_riley',
    }
    const decided = await withTx(t.db, async (tx) =>
      decideHold(tx, {
        hold: (await lockHold(tx, hold.id))!,
        action: 'release',
        note: null,
        actorId: 'user_morgan',
        at: new Date(),
        approved,
      })
    )
    expect(decided).toMatchObject({ state: 'released', note: null })
  })

  it('undoes everything when the transaction around it fails', async () => {
    const request = requestOf({ amount: 250_66n })
    const { holdId } = holdOf(await screenIt(request))

    await expect(
      withTx(t.db, async (tx) => {
        await decideHold(tx, {
          hold: (await lockHold(tx, holdId))!,
          action: 'release',
          note: 'KNOWN_COUNTERPARTY',
          actorId: 'user_riley',
          at: new Date(),
        })
        throw new Error('the response could not be stored')
      })
    ).rejects.toThrow('the response could not be stored')

    expect(await findHold(t.db, holdId)).toMatchObject({
      state: 'open',
      version: 1,
    })
    expect(await timelineOf(t.db, HOLD_AGGREGATE, holdId)).toHaveLength(1)
    expect(await auditOf(holdId)).toHaveLength(1)
    expect(await eventsOf(request)).toEqual([])
  })
})

describe('what the table itself refuses', () => {
  const open = (request: ScreeningRequest) =>
    withTx(t.db, (tx) =>
      openHold(tx, {
        request,
        reason: 'SCREENING_PROVIDER_REVIEW',
        context,
      })
    )

  it('a second open hold for one subject', async () => {
    const request = requestOf()
    await open(request)

    expect(await pgError(open(request))).toMatchObject({
      code: '23505',
      constraint: 'screening_holds_one_open_per_subject',
    })
    expect(await holdsOf(request)).toHaveLength(1)
  })

  it('but not a new hold for a subject whose earlier one was decided', async () => {
    const request = requestOf()
    const first = await open(request)
    await decide(first.id, 'release')

    const second = await open(request)

    expect(second.id).not.toBe(first.id)
    expect(await holdsOf(request)).toHaveLength(2)
  })

  it('a hold for a customer that does not exist', async () => {
    expect(
      await pgError(open(requestOf({ customerId: crypto.randomUUID() })))
    ).toMatchObject({
      code: '23503',
      constraint: 'screening_holds_customer_id_customers_id_fk',
    })
  })

  const patch = (
    holdId: string,
    values: Partial<typeof screeningHolds.$inferInsert>
  ) =>
    t.db.update(screeningHolds).set(values).where(eq(screeningHolds.id, holdId))

  it.each<[string, Partial<typeof screeningHolds.$inferInsert>, string]>([
    [
      'a decision without who decided',
      { state: 'released', decidedAt: new Date() },
      'screening_holds_decision_check',
    ],
    [
      'a decision without when',
      { state: 'released', decidedBy: 'user_riley' },
      'screening_holds_decision_check',
    ],
    [
      'who decided on a hold that is still open',
      { decidedBy: 'user_riley', decidedAt: new Date() },
      'screening_holds_decision_check',
    ],
    [
      'a rejection without a note',
      { state: 'rejected', decidedBy: 'user_riley', decidedAt: new Date() },
      'screening_holds_note_check',
    ],
    [
      'a note on a hold that is still open',
      { note: 'FALSE_MATCH' },
      'screening_holds_note_check',
    ],
    [
      'a note of a rejection on a release',
      {
        state: 'released',
        decidedBy: 'user_riley',
        decidedAt: new Date(),
        note: 'OUTSIDE_POLICY',
      },
      'screening_holds_note_value_check',
    ],
    [
      'a note of a release on a rejection',
      {
        state: 'rejected',
        decidedBy: 'user_riley',
        decidedAt: new Date(),
        note: 'FALSE_MATCH',
      },
      'screening_holds_note_value_check',
    ],
    [
      'a note that is not on the list',
      {
        state: 'rejected',
        decidedBy: 'user_riley',
        decidedAt: new Date(),
        note: 'Looks wrong to me' as 'OUTSIDE_POLICY',
      },
      'screening_holds_note_value_check',
    ],
    [
      'a state it does not know',
      {
        state: 'held' as 'open',
        decidedBy: 'user_riley',
        decidedAt: new Date(),
      },
      'screening_holds_state_check',
    ],
    ['an amount of zero', { amount: 0n }, 'screening_holds_amount_check'],
    [
      'a reason that is a sentence',
      { reason: 'Looks risky to me' },
      'screening_holds_reason_check',
    ],
    [
      'a counterparty kind without a reference',
      { counterpartyReference: null },
      'screening_holds_counterparty_check',
    ],
    [
      'a counterparty kind it does not know',
      { counterpartyKind: 'card' as 'bank_account' },
      'screening_holds_counterparty_kind_check',
    ],
    [
      'a direction it does not know',
      { direction: 'sideways' as 'out' },
      'screening_holds_direction_check',
    ],
    [
      'a subject that is not screened',
      { subjectType: 'order' as 'transfer' },
      'screening_holds_subject_type_check',
    ],
  ])('%s', async (_, values, constraint) => {
    const hold = await openTestHold(t, { customerId })
    expect(await pgError(patch(hold.id, values))).toMatchObject({
      code: '23514',
      constraint,
    })
  })

  it('keeps times to the millisecond, so a cursor can name them exactly', async () => {
    const hold = await openTestHold(t, { customerId })
    const { rows } = await t.pool.query<{ created: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'US') AS created
         FROM screening_holds WHERE id = $1`,
      [hold.id]
    )
    // Microseconds, and the last three are always zero
    expect(rows[0].created).toMatch(/^\d{3}000$/)
  })
})

describe('the event that a hold was decided', () => {
  it('is stored once for a hold, however often and whichever way it is decided', async () => {
    const decide = (resolution: ScreeningResolution) =>
      append(
        t.db,
        screeningEvent({
          subject: { type: 'transfer', id: 'tr_dedupe' },
          holdId: 'hold_dedupe',
          resolution,
        })
      )

    const first = await decide('released')
    const again = await decide('released')
    const other = await decide('rejected')

    expect(first.appended).toBe(true)
    // The holds module reads this as "already decided"
    expect(again).toEqual({ eventId: first.eventId, appended: false })
    expect(other).toEqual({ eventId: first.eventId, appended: false })

    const rows = await t.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, 'tr_dedupe'))
    expect(rows).toHaveLength(1)
    expect(screeningEventPayload(rows[0].payload)).toEqual({
      holdId: 'hold_dedupe',
      resolution: 'released',
    })
  })

  it('is stored for each hold of one subject', async () => {
    const decide = (holdId: string, resolution: ScreeningResolution) =>
      append(
        t.db,
        screeningEvent({
          subject: { type: 'transfer', id: 'tr_two_holds' },
          holdId,
          resolution,
        })
      )
    expect((await decide('hold_a', 'released')).appended).toBe(true)
    expect((await decide('hold_b', 'rejected')).appended).toBe(true)
  })
})
