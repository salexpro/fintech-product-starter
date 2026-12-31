import { describe, expect, it } from 'vitest'

import { HOLD_STATES } from '../compliance/holds'
import { WITHDRAWAL_STATES } from '../transfers/states'
import { TRAVEL_RULE_STATES } from '../travel-rule/record'
import { PERSONA_KEYS, type PersonaKey } from './personas'
import {
  isTourMoving,
  reachedAt,
  TOUR_FORM_PATH,
  TOUR_OBSTACLES,
  TOUR_STAGES,
  TOUR_STEPS,
  tourNow,
  tourStageOf,
  type Tour,
  type TourPayment,
  type TourSay,
} from './tour'

const PAYMENT: TourPayment = {
  transferId: 't1',
  holdId: 'h1',
  stage: 'held',
  toExchange: true,
  twoPeople: false,
  request: null,
  changedAt: '2026-12-24T10:00:00.000Z',
  late: false,
}
const FORM = TOUR_FORM_PATH
const TRANSFER = '/app/transfers/t1'
const HOLD = '/ops/holds/h1'
const REQUEST = '/ops/approvals/a1'
const RECORD = '/ops/travel-rule/t1'
const BOOKS = '/ops/transfers/t1'

const tour = (
  payment: Partial<TourPayment> | null,
  more: Partial<Omit<Tour, 'payment'>> = {}
): Tour => ({
  payment: payment && { ...PAYMENT, ...payment },
  viewer: 'riley',
  reached: 'send',
  paused: false,
  obstacle: null,
  ...more,
})

describe('how far the payment is', () => {
  it.each([
    ['created', null, null, 'checking'],
    ['created', null, 'recorded', 'checking'],
    // Let through by the check, whatever happens to it then
    ['exchanging', null, 'sent', 'unstopped'],
    ['settled', null, 'satisfied', 'unstopped'],
    ['held', 'open', 'recorded', 'held'],
    // Released, before background work has heard of it
    ['held', 'released', 'recorded', 'telling'],
    ['exchanging', 'released', 'sent', 'telling'],
    ['exchanging', 'released', 'satisfied', 'leaving'],
    ['submitting', 'released', 'satisfied', 'leaving'],
    ['submitted', 'released', 'satisfied', 'leaving'],
    ['settled', 'released', 'satisfied', 'left'],
    // A bank payout has no record
    ['held', 'released', null, 'leaving'],
    ['held', 'rejected', 'recorded', 'refused'],
    ['rejected', 'rejected', 'cancelled', 'refused'],
    // Let go, and the exchange or the network said no
    ['failed', 'released', 'declined', 'failed'],
    ['returned', 'released', 'satisfied', 'failed'],
    ['parked', 'released', 'satisfied', 'parked'],
    // The exchange could not answer, so a person has to
    ['exchanging', 'released', 'in_review', 'parked'],
  ] as const)('%s, hold %s, record %s: %s', (transfer, hold, record, stage) => {
    expect(tourStageOf({ transfer, hold, record })).toBe(stage)
  })

  it('knows every state a withdrawal can be in', () => {
    for (const transfer of WITHDRAWAL_STATES) {
      for (const hold of [null, ...HOLD_STATES]) {
        for (const record of [null, ...TRAVEL_RULE_STATES]) {
          expect(TOUR_STAGES).toContain(tourStageOf({ transfer, hold, record }))
        }
      }
    }
  })

  it('waits by itself only where background work goes on', () => {
    expect(TOUR_STAGES.filter(isTourMoving)).toEqual([
      'checking',
      'telling',
      'leaving',
    ])
  })
})

describe('the tour from start to end', () => {
  it('leads through one payment, with one way on at each step', () => {
    const jordan = { viewer: 'jordan' } as const
    // The form names what to press, so the bar has no button
    expect(tourNow(tour(null, jordan), FORM)).toEqual({
      step: 'send',
      say: 'send.form',
      done: false,
      waiting: false,
      ended: false,
      go: null,
    })
    expect(
      tourNow(tour({ holdId: null, stage: 'checking' }, jordan), TRANSFER)
    ).toMatchObject({ say: 'send.checking', waiting: true, go: null })
    // The visitor's own hold is what opens, as Riley
    expect(tourNow(tour({}, jordan), TRANSFER)).toMatchObject({
      say: 'send.done',
      done: true,
      go: { way: 'decide', to: HOLD, as: 'riley' },
    })
    expect(tourNow(tour({}), HOLD)).toMatchObject({
      step: 'decide',
      say: 'decide.release',
      done: false,
      go: null,
    })
    expect(tourNow(tour({ stage: 'telling' }), HOLD)).toMatchObject({
      say: 'decide.released',
      done: true,
      go: { way: 'tell', to: RECORD, as: null },
    })
    expect(tourNow(tour({ stage: 'telling' }), RECORD)).toMatchObject({
      step: 'tell',
      say: 'tell.waiting',
      waiting: true,
      go: null,
    })
    expect(tourNow(tour({ stage: 'leaving' }), RECORD)).toMatchObject({
      say: 'tell.done',
      done: true,
      go: { way: 'book', to: BOOKS, as: null },
    })
    expect(tourNow(tour({ stage: 'leaving' }), BOOKS)).toMatchObject({
      step: 'book',
      say: 'book.waiting',
      waiting: true,
      ended: false,
    })
    expect(tourNow(tour({ stage: 'left' }), BOOKS)).toMatchObject({
      say: 'end.left',
      done: true,
      ended: true,
    })
  })

  it('takes two people for a large payment, and never the one who asked', () => {
    const large = { twoPeople: true }
    const asked = (askedBy: PersonaKey) => ({
      ...large,
      request: { approvalId: 'a1', askedBy },
    })
    expect(tourNow(tour(large), HOLD)).toMatchObject({
      say: 'decide.ask',
      go: null,
    })
    expect(tourNow(tour(asked('riley')), HOLD)).toMatchObject({
      say: 'decide.asked',
      go: { way: 'agree', to: REQUEST, as: 'morgan' },
    })
    expect(
      tourNow(tour(asked('riley'), { viewer: 'morgan' }), REQUEST)
    ).toMatchObject({ say: 'decide.agree', go: null })
    expect(
      tourNow(tour(asked('morgan'), { viewer: 'morgan' }), HOLD).go
    ).toMatchObject({ to: REQUEST, as: 'riley' })
  })

  it('goes from a refusal straight to the books, where nobody was told', () => {
    expect(tourNow(tour({ stage: 'refused' }), HOLD)).toMatchObject({
      say: 'decide.refused',
      go: { way: 'book', to: BOOKS },
    })
    expect(tourNow(tour({ stage: 'refused' }), BOOKS)).toMatchObject({
      say: 'end.refused',
      ended: true,
    })
  })

  it('has no third step for a payment that goes to no exchange', () => {
    expect(
      tourNow(tour({ stage: 'leaving', toExchange: false }), HOLD).go
    ).toMatchObject({ way: 'book', to: BOOKS })
  })

  it('says why a payment that nothing stopped is not the one', () => {
    const free = { holdId: null, stage: 'unstopped' } as const
    expect(tourNow(tour(free, { viewer: 'jordan' }), TRANSFER)).toMatchObject({
      say: 'send.unstopped',
      done: false,
      go: { way: 'back_to_form', to: FORM, as: null },
    })
  })

  it.each([
    ['the work is paused', 'paused', {}, { paused: true }],
    ['it takes longer than usual', 'late', { late: true }, {}],
  ] as const)(
    'says that %s, and has a way out where the visitor would wait',
    (_, say, payment, more) => {
      const telling = tour(
        { stage: 'telling', ...payment },
        { ...more, reached: 'tell' }
      )
      expect(tourNow(telling, RECORD)).toMatchObject({
        say,
        waiting: true,
        ended: true,
        go: null,
      })
      // From another page there is a way back to it first
      expect(tourNow(telling, '/ops')).toMatchObject({
        say,
        ended: false,
        go: { to: RECORD },
      })
      // It holds nobody back from deciding
      expect(tourNow(tour(payment, more), HOLD).say).toBe('decide.release')
    }
  )
})

describe('when Jordan cannot send', () => {
  const jordan = { viewer: 'jordan' } as const
  const free = { holdId: null, stage: 'unstopped' } as const

  it('has the visitor sign in again once the money is spent, which adds some', () => {
    for (const payment of [null, free]) {
      expect(
        tourNow(tour(payment, { ...jordan, obstacle: 'balance' }), FORM)
      ).toEqual({
        step: 'send',
        say: 'send.short',
        done: false,
        waiting: false,
        ended: false,
        go: { way: 'as_jordan', to: FORM, as: 'jordan' },
      })
    }
  })

  it('is over for the day once this browser has sent as much as Jordan may', () => {
    expect(
      tourNow(tour(free, { ...jordan, obstacle: 'limit' }), TRANSFER)
    ).toMatchObject({
      step: 'send',
      say: 'end.limit',
      done: false,
      ended: true,
      go: null,
    })
  })

  it('goes on with a payment that is under way or was stopped', () => {
    for (const obstacle of TOUR_OBSTACLES) {
      const more = { ...jordan, obstacle }
      const checking = { holdId: null, stage: 'checking' } as const
      expect(tourNow(tour(checking, more), TRANSFER).say).toBe('send.checking')
      expect(tourNow(tour({}, more), TRANSFER).say).toBe('send.done')
    }
  })
})

describe('the wrong way round', () => {
  it('leads back from any other page of the console', () => {
    expect(tourNow(tour({}), '/ops/alerts').go).toMatchObject({
      way: 'open_payment',
      to: HOLD,
    })
    expect(
      tourNow(tour({ stage: 'telling' }, { reached: 'tell' }), '/ops').go
    ).toMatchObject({ way: 'open_record', to: RECORD })
  })

  it('tells staff who went back to a page of the customer their own step', () => {
    for (const path of [FORM, TRANSFER]) {
      expect(tourNow(tour({}), path)).toMatchObject({
        step: 'decide',
        go: { to: HOLD, as: null },
      })
    }
  })

  it('shows no books of a payment that nobody has decided about', () => {
    expect(tourNow(tour({}), BOOKS)).toMatchObject({
      step: 'decide',
      go: { to: HOLD },
    })
  })

  it('goes on as Jordan while there is no payment, whoever is signed in', () => {
    for (const viewer of ['riley', 'sam', null] as const) {
      expect(tourNow(tour(null, { viewer }), FORM)).toMatchObject({
        say: 'send.not_jordan',
        go: { to: FORM, as: 'jordan' },
      })
    }
  })

  it('goes on as Riley when an auditor finds the payment', () => {
    expect(tourNow(tour({}, { viewer: 'avery' }), HOLD)).toMatchObject({
      say: 'decide.not_staff',
      go: { to: HOLD, as: 'riley' },
    })
  })

  it('stays at its end once the visitor has seen it, on every page and as anyone', () => {
    const seen = { reached: 'book' } as const
    for (const viewer of ['riley', 'jordan', null] as const) {
      for (const path of [HOLD, FORM, '/ops', '/app']) {
        expect(
          tourNow(tour({ stage: 'left' }, { ...seen, viewer }), path)
        ).toMatchObject({ say: 'end.left_away', ended: true })
      }
    }
  })

  it('remembers the furthest step, and forgets none on the way back', () => {
    const at = tour({ stage: 'left' }, { reached: 'tell' })
    expect(reachedAt(at, HOLD)).toBe('tell')
    expect(reachedAt(at, BOOKS)).toBe('book')
  })
})

describe('every place a visitor can be in', () => {
  const PATHS = [FORM, TRANSFER, HOLD, REQUEST, RECORD, BOOKS, '/app', '/ops']

  /** How far a payment can be, with and without a hold, by its records. */
  const stages = new Map(
    WITHDRAWAL_STATES.flatMap((transfer) =>
      [null, ...HOLD_STATES].flatMap((hold) =>
        [null, ...TRAVEL_RULE_STATES].map((record) => {
          const stage = tourStageOf({ transfer, hold, record })
          return [`${stage}, ${hold !== null}`, { stage, holdId: hold && 'h1' }]
        })
      )
    )
  )
  const payments: (Partial<TourPayment> | null)[] = [
    null,
    ...[...stages.values()]
      .flatMap((at) => [
        { ...at, late: false, toExchange: true },
        { ...at, late: false, toExchange: false },
        { ...at, late: true, toExchange: true },
      ])
      .flatMap((at) => [
        at,
        { ...at, twoPeople: true },
        ...(['riley', 'morgan', null] as const).map((askedBy) => ({
          ...at,
          twoPeople: true,
          request: { approvalId: 'a1', askedBy },
        })),
      ]),
  ]

  function* places(): Generator<[Tour, string]> {
    for (const payment of payments) {
      for (const viewer of [...PERSONA_KEYS, null]) {
        for (const reached of TOUR_STEPS) {
          for (const paused of [false, true]) {
            for (const obstacle of [null, ...TOUR_OBSTACLES]) {
              const at = tour(payment, { viewer, reached, paused, obstacle })
              for (const path of PATHS) yield [at, path]
            }
          }
        }
      }
    }
  }

  /** The places where this holds. A few are enough to see what is wrong. */
  const placesWhere = (isSo: (at: Tour, path: string) => boolean) => {
    const found: string[] = []
    for (const [at, path] of places()) {
      if (found.length < 3 && isSo(at, path)) {
        found.push(JSON.stringify({ path, ...at, says: tourNow(at, path) }))
      }
    }
    return found
  }

  const canSend = ({ viewer, obstacle }: Tour, path: string) =>
    path === FORM && viewer === 'jordan' && obstacle === null
  const canDecide = ({ viewer, payment }: Tour, path: string, two: boolean) =>
    path === HOLD &&
    (viewer === 'riley' || viewer === 'morgan') &&
    payment?.stage === 'held' &&
    payment.request === null &&
    payment.twoPeople === two
  /**
   * The words that name what to press on the page itself, each with whether it
   * is there, and works for this person.
   */
  const onThePage: Partial<
    Record<TourSay, (at: Tour, path: string) => boolean>
  > = {
    'send.form': canSend,
    'send.unstopped': canSend,
    'decide.release': (at, path) => canDecide(at, path, false),
    'decide.ask': (at, path) => canDecide(at, path, true),
    'decide.agree': ({ viewer, payment }, path) =>
      path === REQUEST &&
      (viewer === 'riley' || viewer === 'morgan') &&
      payment?.stage === 'held' &&
      payment.request?.askedBy !== viewer,
  }

  it('has a way on: a button to somewhere else, something to press here, a short wait, or the ways out', () => {
    expect(
      placesWhere((at, path) => {
        const now = tourNow(at, path)
        // As somebody else it is another page
        if (now.go) return now.go.as === null && now.go.to === path
        if (now.ended) return false
        const isShort = !at.paused && !at.payment?.late
        return now.waiting
          ? !isShort || !isTourMoving(at.payment!.stage)
          : onThePage[now.say]?.(at, path) !== true
      })
    ).toEqual([])
  })

  it('comes to one of these by the buttons alone, and never goes round in a circle', () => {
    expect(
      placesWhere((from, path) => {
        let [at, here] = [from, path]
        for (let presses = 0; presses < 5; presses += 1) {
          const { go } = tourNow(at, here)
          if (go === null) return false
          at = {
            ...at,
            viewer: go.as ?? at.viewer,
            reached: reachedAt(at, go.to),
            // Signing in as Jordan adds money, and lifts no limit
            obstacle:
              go.as === 'jordan' && at.obstacle === 'balance'
                ? null
                : at.obstacle,
          }
          here = go.to
        }
        return true
      })
    ).toEqual([])
  })
})
