import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import { APPROVAL_GATE_REASONS, approvalGate } from '../approvals/gate'
import { KYB_GATE_REASONS, kybActionGate } from '../business/ops-gate'
import { HOLD_GATE_REASONS, holdActionGate } from '../compliance/gate'
import { CONVERSION_POLLING_MAX_AGE_MS } from '../conversions/conversion'
import {
  CONVERSION_GATE_REASONS,
  conversionOpsGate,
} from '../conversions/ops-gate'
import {
  CUSTOMER_GATE_REASONS,
  customerActionGate,
} from '../customers/ops-gate'
import { KYC_GATE_REASONS, kycActionGate } from '../onboarding/ops-gate'
import { OUTBOX_EVENT_GATE_REASONS, outboxEventGate } from '../outbox/ops-gate'
import { ORDER_POLLING_MAX_AGE_MS } from '../orders/limits'
import { ORDER_GATE_REASONS, orderOpsGate } from '../orders/ops-gate'
import type { Gate } from '../ops/gate'
import { BREAK_GATE_REASONS, breakActionGate } from '../reconciliation/gate'
import {
  TRAVEL_RULE_GATE_REASONS,
  travelRuleActionGate,
} from '../travel-rule/ops-gate'
import { isReasonCode } from '../shared/reason-code'
import {
  TRANSFER_GATE_REASONS,
  transferActionGate,
} from '../transfers/ops-gate'
import {
  DEMO_JOURNEY_CODES,
  otherTourMessage,
  type DemoStaffName,
  type JourneyCheck,
} from './journeys'

// Every gate of an ops action on a record a customer makes, and the
// requeue of a dead event of one, answers the journey rule the same
// way: last, after every rule of its own, and only when it is asked.

const NOW = new Date('2026-03-10T12:00:00.000Z')
const ACTOR = 'user_staff'
const CUSTOMER = 'user_customer'
const reviewer = permissionsFor(['ops_reviewer'])
const admin = permissionsFor(['ops_admin'])

type AnyGate = Gate<string, string>

interface GateCase {
  name: string
  staff: DemoStaffName
  reasons: readonly string[]
  /** The gate, with the journeys given and every other rule passing. */
  open: (journey?: JourneyCheck) => AnyGate
  /** The gate, with a rule of its own that refuses. */
  closed: (journey?: JourneyCheck) => AnyGate
}

const requestGate = (state: 'pending' | 'declined', journey?: JourneyCheck) =>
  approvalGate({
    request: {
      state,
      expiresAt: new Date(NOW.getTime() + 1),
      requestedBy: 'user_admin',
      aboutUserId: CUSTOMER,
    },
    subjectUnchanged: true,
    permissions: reviewer,
    actorId: ACTOR,
    now: NOW,
    journey,
  })

const travelRuleGate = (
  state: 'in_review' | 'satisfied',
  journey?: JourneyCheck
) =>
  travelRuleActionGate({
    record: {
      state,
      heldBy: 'provider',
      providerId: 'harbor',
      recipient: 'self',
      reviewReason: 'NO_ANSWER',
      controlShown: false,
      assessedHolderId: null,
    },
    permissions: reviewer,
    actorId: ACTOR,
    customerUserId: CUSTOMER,
    journey,
  })

const accountGate = (
  status: 'active' | 'restricted' | 'closed',
  journey?: JourneyCheck
) =>
  customerActionGate({
    customer: { status },
    permissions: admin,
    actorId: ACTOR,
    customerUserId: CUSTOMER,
    journey,
  })

const GATES: GateCase[] = [
  {
    name: 'an account to freeze',
    staff: 'Riley',
    reasons: CUSTOMER_GATE_REASONS,
    open: (journey) => accountGate('active', journey),
    closed: (journey) => accountGate('closed', journey),
  },
  {
    name: 'a frozen account',
    staff: 'Morgan',
    reasons: CUSTOMER_GATE_REASONS,
    open: (journey) => accountGate('restricted', journey),
    closed: (journey) => accountGate('closed', journey),
  },
  {
    name: 'a hold',
    staff: 'Riley',
    reasons: HOLD_GATE_REASONS,
    open: (journey) =>
      holdActionGate({
        hold: { state: 'open' },
        permissions: reviewer,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      holdActionGate({
        hold: { state: 'released' },
        permissions: reviewer,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'a Travel Rule record',
    staff: 'Riley',
    reasons: TRAVEL_RULE_GATE_REASONS,
    open: (journey) => travelRuleGate('in_review', journey),
    closed: (journey) => travelRuleGate('satisfied', journey),
  },
  {
    name: 'a request for a second person',
    staff: 'Riley',
    reasons: APPROVAL_GATE_REASONS,
    open: (journey) => requestGate('pending', journey),
    closed: (journey) => requestGate('declined', journey),
  },
  {
    name: 'an identity application',
    staff: 'Riley',
    reasons: KYC_GATE_REASONS,
    open: (journey) =>
      kycActionGate({
        application: { state: 'in_review' },
        permissions: reviewer,
        actorId: ACTOR,
        applicantUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      kycActionGate({
        application: { state: 'in_review' },
        permissions: [],
        actorId: ACTOR,
        applicantUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'a business application',
    staff: 'Riley',
    reasons: KYB_GATE_REASONS,
    open: (journey) =>
      kybActionGate({
        application: { state: 'in_review' },
        outcomes: ['clear', 'refer'],
        permissions: reviewer,
        actorId: ACTOR,
        applicantUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      kybActionGate({
        application: { state: 'in_review' },
        outcomes: ['clear'],
        permissions: [],
        actorId: ACTOR,
        applicantUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'a transfer',
    staff: 'Morgan',
    reasons: TRANSFER_GATE_REASONS,
    open: (journey) =>
      transferActionGate({
        transfer: { kind: 'deposit', state: 'parked', parkedFrom: 'pending' },
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      transferActionGate({
        transfer: { kind: 'deposit', state: 'parked', parkedFrom: 'pending' },
        permissions: reviewer,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'an order',
    staff: 'Morgan',
    reasons: ORDER_GATE_REASONS,
    open: (journey) =>
      orderOpsGate({
        order: {
          state: 'submitted',
          createdAt: new Date(NOW.getTime() - ORDER_POLLING_MAX_AGE_MS),
        },
        deadEvent: false,
        now: NOW,
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      orderOpsGate({
        order: { state: 'filled', createdAt: NOW },
        deadEvent: false,
        now: NOW,
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'a conversion',
    staff: 'Morgan',
    reasons: CONVERSION_GATE_REASONS,
    open: (journey) =>
      conversionOpsGate({
        conversion: {
          state: 'submitted',
          pollingSince: new Date(NOW.getTime() - CONVERSION_POLLING_MAX_AGE_MS),
        },
        events: { dead: false, unfinished: false },
        now: NOW,
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      conversionOpsGate({
        conversion: { state: 'confirmed', pollingSince: null },
        events: { dead: false, unfinished: false },
        now: NOW,
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'a reconciliation break',
    staff: 'Morgan',
    reasons: BREAK_GATE_REASONS,
    open: (journey) =>
      breakActionGate({
        break: {
          state: 'open',
          type: 'unknown_at_bank',
          bankShort: false,
          recordEnded: false,
          cannotAsk: false,
          kept: false,
          booked: false,
        },
        hasOffset: true,
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
    closed: (journey) =>
      breakActionGate({
        break: {
          state: 'cleared',
          type: 'unknown_at_bank',
          bankShort: false,
          recordEnded: false,
          cannotAsk: false,
          kept: false,
          booked: false,
        },
        hasOffset: true,
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
        journey,
      }),
  },
  {
    name: 'a dead event of such a record',
    staff: 'Morgan',
    reasons: OUTBOX_EVENT_GATE_REASONS,
    open: (journey) =>
      outboxEventGate({
        event: { status: 'dead', handled: true },
        permissions: admin,
        journey,
      }),
    closed: (journey) =>
      outboxEventGate({
        event: { status: 'pending', handled: true },
        permissions: admin,
        journey,
      }),
  },
]

const OTHER: JourneyCheck = { record: 'journey-a', caller: 'journey-b' }
const NO_JOURNEY: JourneyCheck = { record: 'journey-a', caller: null }
const SAME: JourneyCheck = { record: 'journey-a', caller: 'journey-a' }
const WORLD: JourneyCheck = { record: null, caller: 'journey-b' }

/** The actions a gate lets through. */
const openActions = (gate: AnyGate) =>
  Object.entries(gate)
    .filter(([, answer]) => answer.allowed)
    .map(([action]) => action)

describe.each(GATES)('the journey rule on $name', (gate) => {
  it('has a code of its own among the reasons, last', () => {
    expect(gate.reasons.at(-1)).toBe(DEMO_JOURNEY_CODES.other_tour)
    expect(isReasonCode(DEMO_JOURNEY_CODES.other_tour)).toBe(true)
  })

  it('lets something through when every rule passes', () => {
    expect(openActions(gate.open()).length).toBeGreaterThan(0)
  })

  it('is not asked without a check, as outside demo mode', () => {
    expect(gate.open(undefined)).toEqual(gate.open())
  })

  it('leaves the same journey and the world open', () => {
    expect(gate.open(SAME)).toEqual(gate.open())
    expect(gate.open(WORLD)).toEqual(gate.open())
  })

  it.each([
    ['another browser', OTHER],
    ['a browser with no journey', NO_JOURNEY],
  ])('refuses %s, naming who fits', (_, journey) => {
    const answers = gate.open(journey)
    for (const action of openActions(gate.open())) {
      expect(answers[action]).toEqual({
        allowed: false,
        reason: DEMO_JOURNEY_CODES.other_tour,
        message: otherTourMessage(gate.staff),
      })
    }
  })

  it('answers after every rule of its own', () => {
    expect(gate.closed(OTHER)).toEqual(gate.closed())
    for (const answer of Object.values(gate.closed())) {
      expect(answer.allowed).toBe(false)
    }
  })
})
