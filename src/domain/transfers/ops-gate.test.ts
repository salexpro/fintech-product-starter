import { describe, expect, it } from 'vitest'

import { permissionsFor, type Permission } from '../authz/permissions'
import { ROLES } from '../authz/roles'
import { isReasonCode } from '../shared/reason-code'
import {
  EXIT_EFFECT_LABELS,
  EXIT_EFFECTS,
  exitEffectOf,
  exitLineOf,
  exitOptionsOf,
  noteFitsEffect,
  parkReasonCopy,
  noteFitsPark,
  providerMayHaveOf,
  RESOLVE_NOTES_BY_EFFECT,
  WITHDRAWAL_PARKS_AT_PROVIDER,
  resolveNotesFor,
  TRANSFER_EXITS,
  TRANSFER_GATE_MESSAGES,
  TRANSFER_GATE_REASONS,
  TRANSFER_OPS_ERROR_CODES,
  TRANSFER_RESOLVE_NOTE_LABELS,
  TRANSFER_RESOLVE_NOTES,
  transferActionGate,
  transferExitAnswer,
  transferReasonLabel,
  type TransferExit,
  type TransferGateInput,
  type TransferGateReason,
} from './ops-gate'
import { TRANSFER_REASONS } from './reasons'
import { PARKABLE_STATES, STATES_BY_KIND, type TransferState } from './states'
import { TRANSFER_KINDS, type TransferKind } from './transfer'

const ACTOR = 'user_morgan'
const CUSTOMER = 'user_jordan'

/**
 * Every place a transfer can stand, as the gate sees it: each state of
 * each kind, and a parked one once for each state it can be parked from.
 */
const places = TRANSFER_KINDS.flatMap((kind) =>
  STATES_BY_KIND[kind].flatMap((state): TransferGateInput['transfer'][] =>
    state === 'parked'
      ? PARKABLE_STATES[kind].map((parkedFrom) => ({
          kind,
          state,
          parkedFrom,
        }))
      : [{ kind, state, parkedFrom: null }]
  )
)

const cases = places.flatMap((transfer) =>
  [...ROLES, null].flatMap((role) =>
    [false, true].map((own) => ({ transfer, role, own }) as const)
  )
)

/**
 * The ways out of `parked`, written out by hand from the tables in
 * docs/flows/deposit.md and withdrawal.md, and not read from the code
 * under test.
 */
const WAYS_OUT: Record<TransferKind, Record<string, readonly string[]>> = {
  deposit: {
    created: ['created', 'failed'],
    submitted: ['submitted', 'settled', 'returned', 'failed'],
    pending: ['pending', 'settled', 'returned', 'failed'],
    settled: ['settled', 'returned'],
  },
  withdrawal: {
    created: ['created', 'failed'],
    submitting: ['submitting', 'settled', 'failed'],
    submitted: ['submitted', 'settled', 'failed'],
  },
}

/** The answer the rules give, written out apart from the function. */
function expected(
  transfer: TransferGateInput['transfer'],
  to: string,
  permissions: readonly Permission[],
  own: boolean
): TransferGateReason | null {
  if (transfer.state !== 'parked') return 'TRANSFER_NOT_PARKED'
  const ways = WAYS_OUT[transfer.kind][transfer.parkedFrom ?? ''] ?? []
  if (!ways.includes(to)) return 'TRANSFER_EXIT_NOT_ALLOWED'
  if (!permissions.includes('ops:transfers:resolve')) {
    return 'TRANSFER_RESOLVE_NOT_PERMITTED'
  }
  if (own) return 'TRANSFER_OWN_CUSTOMER'
  return null
}

const label = (transfer: TransferGateInput['transfer']) =>
  transfer.parkedFrom
    ? `${transfer.kind} parked at ${transfer.parkedFrom}`
    : `${transfer.kind} ${transfer.state}`

describe('transferActionGate: the whole matrix', () => {
  it('covers every state of each kind, every role and both sides of the own rule', () => {
    const states =
      STATES_BY_KIND.deposit.length -
      1 +
      PARKABLE_STATES.deposit.length +
      STATES_BY_KIND.withdrawal.length -
      1 +
      PARKABLE_STATES.withdrawal.length
    expect(places).toHaveLength(states)
    expect(cases).toHaveLength(states * (ROLES.length + 1) * 2)
  })

  it.each(cases.map((entry) => [label(entry.transfer), entry] as const))(
    '%s',
    (_, { transfer, role, own }) => {
      const permissions = role ? permissionsFor([role]) : []
      const gate = transferActionGate({
        transfer,
        permissions,
        actorId: ACTOR,
        customerUserId: own ? ACTOR : CUSTOMER,
      })

      expect(Object.keys(gate)).toEqual([...TRANSFER_EXITS])
      for (const to of TRANSFER_EXITS) {
        const reason = expected(transfer, to, permissions, own)
        expect(gate[to], `${role} to ${to}`).toEqual(
          reason === null
            ? { allowed: true }
            : {
                allowed: false,
                reason,
                message: TRANSFER_GATE_MESSAGES[reason],
              }
        )
      }
    }
  )

  it('opens a way out to an admin, and to nobody else', () => {
    const transfer = {
      kind: 'withdrawal',
      state: 'parked',
      parkedFrom: 'submitting',
    } as const
    const allowed = ROLES.filter(
      (role) =>
        transferExitAnswer(
          {
            transfer,
            permissions: permissionsFor([role]),
            actorId: ACTOR,
            customerUserId: CUSTOMER,
          },
          'failed'
        ).allowed
    )
    expect(allowed).toEqual(['ops_admin'])
  })

  it('opens exactly the ways out the machine allows, from every state', () => {
    for (const kind of TRANSFER_KINDS) {
      for (const parkedFrom of PARKABLE_STATES[kind]) {
        const gate = transferActionGate({
          transfer: { kind, state: 'parked', parkedFrom },
          permissions: permissionsFor(['ops_admin']),
          actorId: ACTOR,
          customerUserId: CUSTOMER,
        })
        const open = TRANSFER_EXITS.filter((to) => gate[to].allowed)
        expect(open, `${kind} parked at ${parkedFrom}`).toEqual(
          TRANSFER_EXITS.filter((to) => WAYS_OUT[kind][parkedFrom].includes(to))
        )
      }
    }
  })
})

describe('the order of the rules', () => {
  const admin = permissionsFor(['ops_admin'])

  it('names a transfer that is not parked first, whoever asks and wherever to', () => {
    const answer = transferExitAnswer(
      {
        transfer: { kind: 'deposit', state: 'settled', parkedFrom: null },
        permissions: [],
        actorId: CUSTOMER,
        customerUserId: CUSTOMER,
      },
      'submitting'
    )
    expect(answer).toMatchObject({ reason: 'TRANSFER_NOT_PARKED' })
  })

  it('names a way out the machine refuses before the role and the own rule', () => {
    const answer = transferExitAnswer(
      {
        transfer: {
          kind: 'withdrawal',
          state: 'parked',
          parkedFrom: 'created',
        },
        permissions: [],
        actorId: CUSTOMER,
        customerUserId: CUSTOMER,
      },
      'submitting'
    )
    expect(answer).toMatchObject({ reason: 'TRANSFER_EXIT_NOT_ALLOWED' })
  })

  it('names a missing permission before the own rule', () => {
    const answer = transferExitAnswer(
      {
        transfer: { kind: 'deposit', state: 'parked', parkedFrom: 'pending' },
        permissions: permissionsFor(['ops_reviewer']),
        actorId: CUSTOMER,
        customerUserId: CUSTOMER,
      },
      'failed'
    )
    expect(answer).toMatchObject({ reason: 'TRANSFER_RESOLVE_NOT_PERMITTED' })
  })

  it('stops an admin at a transfer of their own, and not at one whose customer is unknown', () => {
    const transfer = {
      kind: 'deposit',
      state: 'parked',
      parkedFrom: 'submitted',
    } as const
    expect(
      transferExitAnswer(
        { transfer, permissions: admin, actorId: ACTOR, customerUserId: ACTOR },
        'settled'
      )
    ).toMatchObject({ reason: 'TRANSFER_OWN_CUSTOMER' })
    expect(
      transferExitAnswer(
        { transfer, permissions: admin, actorId: ACTOR, customerUserId: null },
        'settled'
      )
    ).toEqual({ allowed: true })
  })

  it('never lets a parked transfer without a state to come back to out', () => {
    const answer = transferExitAnswer(
      {
        transfer: { kind: 'deposit', state: 'parked', parkedFrom: null },
        permissions: admin,
        actorId: ACTOR,
        customerUserId: CUSTOMER,
      },
      'failed'
    )
    expect(answer).toMatchObject({ reason: 'TRANSFER_EXIT_NOT_ALLOWED' })
  })
})

describe('the reasons', () => {
  it('are reason codes, and the API answers with the ones it has codes for', () => {
    expect(TRANSFER_GATE_REASONS).toEqual([
      'TRANSFER_NOT_PARKED',
      'TRANSFER_EXIT_NOT_ALLOWED',
      'TRANSFER_NOT_HANDED_OVER',
      'TRANSFER_RESOLVE_NOT_PERMITTED',
      'TRANSFER_OWN_CUSTOMER',
      'DEMO_OTHER_TOUR',
    ])
    for (const reason of TRANSFER_GATE_REASONS) {
      expect(isReasonCode(reason), reason).toBe(true)
    }
    for (const code of Object.values(TRANSFER_OPS_ERROR_CODES)) {
      expect(TRANSFER_GATE_REASONS).toContain(code)
    }
  })

  it('each have one short sentence, in plain words', () => {
    for (const reason of TRANSFER_GATE_REASONS) {
      const message = TRANSFER_GATE_MESSAGES[reason]
      expect(message).toMatch(/^[A-Z].*\.$/)
      expect(message.length).toBeLessThan(100)
      expect(message).not.toMatch(/[–—]/)
      expect(message).not.toContain(reason)
    }
  })
})

describe('what each way out does', () => {
  it('carries on when it goes back, and ends otherwise', () => {
    expect(exitEffectOf('submitting', 'submitting')).toBe('resume')
    expect(exitEffectOf('submitted', 'settled')).toBe('settle')
    expect(exitEffectOf('pending', 'returned')).toBe('return')
    expect(exitEffectOf('created', 'failed')).toBe('fail')
    // A deposit parked at settled that stays settled carries on
    expect(exitEffectOf('settled', 'settled')).toBe('resume')
  })

  it('lists the ways out of a parked transfer, and none of any other', () => {
    expect(
      exitOptionsOf({
        kind: 'withdrawal',
        state: 'parked',
        parkedFrom: 'submitting',
      })
    ).toEqual([
      { to: 'submitting', effect: 'resume' },
      { to: 'settled', effect: 'settle' },
      { to: 'failed', effect: 'fail' },
    ])
    expect(
      exitOptionsOf({ kind: 'deposit', state: 'parked', parkedFrom: 'settled' })
    ).toEqual([
      { to: 'settled', effect: 'resume' },
      { to: 'returned', effect: 'return' },
    ])
    expect(
      exitOptionsOf({ kind: 'deposit', state: 'pending', parkedFrom: null })
    ).toEqual([])
  })

  it('has a label and one plain line for every way out of every park', () => {
    for (const effect of EXIT_EFFECTS) {
      expect(EXIT_EFFECT_LABELS[effect]).toMatch(/^[A-Z][a-z ]+$/)
    }
    for (const kind of TRANSFER_KINDS) {
      for (const parkedFrom of PARKABLE_STATES[kind] as TransferState[]) {
        const ways = exitOptionsOf({ kind, state: 'parked', parkedFrom })
        expect(ways.length).toBeGreaterThan(0)
        for (const { to } of ways) {
          const line = exitLineOf(kind, parkedFrom, to)
          expect(line, `${kind} ${parkedFrom} to ${to}`).toMatch(/^[A-Z].*\.$/)
          expect(line).not.toMatch(/[–—]/)
        }
      }
    }
    expect(exitLineOf('withdrawal', 'submitting', 'failed')).toContain(
      'give the money back'
    )
    expect(exitLineOf('deposit', 'submitted', 'settled')).toContain(
      'post the settlement'
    )
  })

  it('says of a payout when carrying on takes it past a freeze', () => {
    const line = (
      kind: TransferKind,
      state: TransferState & TransferExit,
      stopped = { reason: 'PROVIDER_RETRIES_EXHAUSTED', frozenSince: true }
    ) => exitLineOf(kind, state, state, stopped)
    const pastFreeze = /^Pay it out after all\. The account was frozen/
    expect(line('withdrawal', 'submitting')).toMatch(pastFreeze)
    expect(line('withdrawal', 'created')).toMatch(pastFreeze)
    // Nothing of these goes out by it
    expect(line('withdrawal', 'submitted')).not.toMatch(pastFreeze)
    expect(line('deposit', 'created')).not.toMatch(pastFreeze)
    expect(
      line('withdrawal', 'submitting', {
        reason: 'PROVIDER_RETRIES_EXHAUSTED',
        frozenSince: false,
      })
    ).not.toMatch(pastFreeze)
  })
})

describe('the notes', () => {
  it('are reason codes with a label each', () => {
    for (const note of TRANSFER_RESOLVE_NOTES) {
      expect(isReasonCode(note), note).toBe(true)
      expect(TRANSFER_RESOLVE_NOTE_LABELS[note]).toMatch(/^[A-Z][^.]*$/)
    }
  })

  it('offer each way out a few that fit, and only those', () => {
    for (const effect of EXIT_EFFECTS) {
      expect(RESOLVE_NOTES_BY_EFFECT[effect].length).toBeGreaterThan(0)
    }
    expect(noteFitsEffect('DUPLICATE', 'fail')).toBe(true)
    expect(noteFitsEffect('DUPLICATE', 'settle')).toBe(false)
    expect(noteFitsEffect('CUSTOMER_REQUEST', 'resume')).toBe(false)
    expect(noteFitsEffect('PROVIDER_WORKING_AGAIN', 'resume')).toBe(true)
    expect(noteFitsEffect('CONFIRMED_WITH_BANK', 'return')).toBe(true)
  })
})

describe('the words for a reason', () => {
  it('say why a transfer was parked, for every reason it is parked with', () => {
    for (const reason of [
      TRANSFER_REASONS.provider_retries_exhausted,
      TRANSFER_REASONS.refused_on_retry,
      TRANSFER_REASONS.status_checks_exhausted,
      TRANSFER_REASONS.status_unreadable,
      TRANSFER_REASONS.late_return_uncovered,
      TRANSFER_REASONS.customer_not_payable,
    ]) {
      const copy = parkReasonCopy(reason)
      expect(copy.label).not.toBe(reason)
      expect(copy.meaning).toMatch(/^[A-Z].*\.$/)
      expect(copy.meaning).not.toMatch(/[–—]/)
    }
    expect(parkReasonCopy('SOMETHING_NEW')).toMatchObject({
      label: 'SOMETHING_NEW',
    })
  })

  it('name every stored reason and every note, and nothing they do not know', () => {
    for (const reason of Object.values(TRANSFER_REASONS)) {
      expect(transferReasonLabel(reason), reason).toEqual(expect.any(String))
    }
    for (const note of TRANSFER_RESOLVE_NOTES) {
      expect(transferReasonLabel(note)).toBe(TRANSFER_RESOLVE_NOTE_LABELS[note])
    }
    // The step a hold adds reads as the hold does, not as its code
    expect(transferReasonLabel('SCREENING_PROVIDER_REVIEW')).toBe(
      'Provider asked for a review'
    )
    expect(transferReasonLabel('SOMETHING_NEW')).toBeNull()
    expect(transferReasonLabel(null)).toBeNull()
  })
})

describe('a payout the provider never received', () => {
  const payout = (
    failureReason: string,
    providerMayHave: boolean | null,
    role: (typeof ROLES)[number] = 'ops_admin'
  ): TransferGateInput => ({
    transfer: {
      kind: 'withdrawal',
      state: 'parked',
      parkedFrom: 'submitting',
      failureReason,
    },
    providerMayHave,
    permissions: permissionsFor([role]),
    actorId: ACTOR,
    customerUserId: CUSTOMER,
  })

  it.each([
    [TRANSFER_REASONS.customer_not_payable, null],
    [TRANSFER_REASONS.customer_not_payable, false],
    [TRANSFER_REASONS.provider_retries_exhausted, false],
  ] as const)(
    'cannot be marked settled when parked with %s and providerMayHave %s',
    (reason, providerMayHave) => {
      const gate = transferActionGate(payout(reason, providerMayHave))
      expect(gate.settled).toEqual({
        allowed: false,
        reason: 'TRANSFER_NOT_HANDED_OVER',
        message: TRANSFER_GATE_MESSAGES.TRANSFER_NOT_HANDED_OVER,
      })
      // The other ways out stay open
      expect(gate.submitting).toEqual({ allowed: true })
      expect(gate.failed).toEqual({ allowed: true })
    }
  )

  it.each([
    [TRANSFER_REASONS.customer_not_payable, true],
    [TRANSFER_REASONS.provider_retries_exhausted, true],
    [TRANSFER_REASONS.provider_retries_exhausted, null],
    [TRANSFER_REASONS.refused_on_retry, true],
  ] as const)(
    'can be marked settled when parked with %s and providerMayHave %s',
    (reason, providerMayHave) => {
      expect(
        transferActionGate(payout(reason, providerMayHave)).settled
      ).toEqual({ allowed: true })
    }
  )

  it('is named before the role, and after a way out the machine refuses', () => {
    expect(
      transferActionGate(
        payout(TRANSFER_REASONS.customer_not_payable, null, 'ops_reviewer')
      ).settled
    ).toMatchObject({ reason: 'TRANSFER_NOT_HANDED_OVER' })
    expect(
      transferActionGate({
        ...payout(TRANSFER_REASONS.customer_not_payable, null),
        transfer: {
          kind: 'withdrawal',
          state: 'parked',
          parkedFrom: 'created',
          failureReason: TRANSFER_REASONS.customer_not_payable,
        },
      }).settled
    ).toMatchObject({ reason: 'TRANSFER_EXIT_NOT_ALLOWED' })
  })

  it('leaves deposits and payouts already with the provider alone', () => {
    for (const parkedFrom of ['submitted'] as const) {
      expect(
        transferActionGate({
          ...payout(TRANSFER_REASONS.customer_not_payable, null),
          transfer: {
            kind: 'withdrawal',
            state: 'parked',
            parkedFrom,
            failureReason: TRANSFER_REASONS.status_checks_exhausted,
          },
        }).settled
      ).toEqual({ allowed: true })
    }
  })
})

describe('failing a payout the provider may have taken', () => {
  it("takes only the provider's word that it did not", () => {
    expect(resolveNotesFor('fail', { providerMayHave: true })).toEqual([
      'CONFIRMED_WITH_PROVIDER',
    ])
    expect(
      noteFitsPark('CONFIRMED_WITH_PROVIDER', 'fail', { providerMayHave: true })
    ).toBe(true)
    for (const note of [
      'CONFIRMED_WITH_BANK',
      'CUSTOMER_REQUEST',
      'DUPLICATE',
    ] as const) {
      expect(noteFitsPark(note, 'fail', { providerMayHave: true }), note).toBe(
        false
      )
    }
  })

  it('changes nothing when the park says the provider cannot have it or says nothing, or for another way out', () => {
    for (const providerMayHave of [false, null]) {
      expect(resolveNotesFor('fail', { providerMayHave })).toEqual(
        RESOLVE_NOTES_BY_EFFECT.fail
      )
      expect(noteFitsPark('DUPLICATE', 'fail', { providerMayHave })).toBe(true)
    }
    for (const effect of ['resume', 'settle', 'return'] as const) {
      expect(resolveNotesFor(effect, { providerMayHave: true })).toEqual(
        RESOLVE_NOTES_BY_EFFECT[effect]
      )
    }
  })
})

describe('whether the provider may have a parked transfer', () => {
  const parked = (
    kind: TransferKind,
    parkedFrom: TransferState,
    failureReason: string
  ) => ({ kind, parkedFrom, failureReason })

  it('is what the park recorded, when it recorded it', () => {
    for (const recorded of [true, false]) {
      expect(
        providerMayHaveOf(
          parked(
            'withdrawal',
            'submitting',
            TRANSFER_REASONS.provider_retries_exhausted
          ),
          recorded
        )
      ).toBe(recorded)
      expect(
        providerMayHaveOf(
          parked(
            'withdrawal',
            'submitting',
            TRANSFER_REASONS.customer_not_payable
          ),
          recorded
        )
      ).toBe(recorded)
    }
  })

  it('is true for a payout parked after its tries ran out, also from a park that did not say', () => {
    // The payout's own tries, or the status checks of one the provider has
    for (const parkedFrom of ['submitting', 'submitted'] as const) {
      expect(
        providerMayHaveOf(
          parked(
            'withdrawal',
            parkedFrom,
            TRANSFER_REASONS.provider_retries_exhausted
          ),
          null
        ),
        parkedFrom
      ).toBe(true)
    }
  })

  it('is true for a payout parked after the hand-over, whatever the park says', () => {
    for (const reason of [
      TRANSFER_REASONS.status_checks_exhausted,
      TRANSFER_REASONS.status_unreadable,
      TRANSFER_REASONS.provider_retries_exhausted,
      TRANSFER_REASONS.customer_not_payable,
    ]) {
      for (const recorded of [null, false, true]) {
        expect(
          providerMayHaveOf(
            parked('withdrawal', 'submitted', reason),
            recorded
          ),
          `${reason} ${recorded}`
        ).toBe(true)
      }
    }
  })

  it('names every state after the hand-over a payout can be parked from', () => {
    // Written out from the machine: a payout is parked before it is
    // screened (created), on its way to the provider (submitting), or
    // once the provider took it (submitted)
    expect(PARKABLE_STATES.withdrawal).toEqual([
      'created',
      'submitting',
      'submitted',
    ])
    expect(WITHDRAWAL_PARKS_AT_PROVIDER).toEqual(['submitted'])
  })

  it("makes failing a payout parked after the hand-over take the provider's word", () => {
    const providerMayHave = providerMayHaveOf(
      parked(
        'withdrawal',
        'submitted',
        TRANSFER_REASONS.status_checks_exhausted
      ),
      false
    )
    expect(resolveNotesFor('fail', { providerMayHave })).toEqual([
      'CONFIRMED_WITH_PROVIDER',
    ])
    expect(
      noteFitsPark('CONFIRMED_WITH_BANK', 'fail', { providerMayHave })
    ).toBe(false)
  })

  it('is unknown for any other park that did not say', () => {
    for (const [kind, parkedFrom, reason] of [
      ['withdrawal', 'submitting', TRANSFER_REASONS.customer_not_payable],
      ['withdrawal', 'created', TRANSFER_REASONS.provider_retries_exhausted],
      ['deposit', 'created', TRANSFER_REASONS.provider_retries_exhausted],
      ['deposit', 'submitted', TRANSFER_REASONS.provider_retries_exhausted],
    ] as const) {
      expect(
        providerMayHaveOf(parked(kind, parkedFrom, reason), null),
        `${kind} ${parkedFrom} ${reason}`
      ).toBeNull()
    }
  })

  it('makes the gate and the notes treat an old park of a payout as one the provider may have', () => {
    const input: TransferGateInput = {
      transfer: {
        kind: 'withdrawal',
        state: 'parked',
        parkedFrom: 'submitting',
        failureReason: TRANSFER_REASONS.provider_retries_exhausted,
      },
      providerMayHave: null,
      permissions: permissionsFor(['ops_admin']),
      actorId: ACTOR,
      customerUserId: CUSTOMER,
    }
    expect(transferActionGate(input).settled).toEqual({ allowed: true })
    const providerMayHave = providerMayHaveOf(input.transfer, null)
    expect(resolveNotesFor('fail', { providerMayHave })).toEqual([
      'CONFIRMED_WITH_PROVIDER',
    ])
  })
})
