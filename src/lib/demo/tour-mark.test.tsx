import { beforeEach, describe, expect, it } from 'vitest'

import { TOUR_STEPS } from '~domain/demo/tour'

import {
  clearTourMark,
  readTourMark,
  TOUR_COOKIE,
  writeTourMark,
} from './tour-mark'

const startedAt = new Date('2026-12-24T10:00:00.123Z')

beforeEach(clearTourMark)

describe('the mark of a tour that is on', () => {
  it.each(TOUR_STEPS)('comes back as it was written, at %s', (reached) => {
    writeTourMark({ startedAt, reached })
    expect(readTourMark(document.cookie)).toEqual({ startedAt, reached })
  })

  it('moves on in place, and goes when the visitor leaves', () => {
    writeTourMark({ startedAt, reached: 'send' })
    writeTourMark({ startedAt, reached: 'book' })
    expect(document.cookie.match(new RegExp(TOUR_COOKIE, 'g'))).toHaveLength(1)
    expect(readTourMark(document.cookie)?.reached).toBe('book')
    clearTourMark()
    expect(readTourMark(document.cookie)).toBeNull()
  })

  it('is found among the other cookies of a request', () => {
    expect(
      readTourMark(
        `acme.session_token=x.y; ${TOUR_COOKIE}=1798106400123.tell; other=1`
      )
    ).toEqual({ startedAt: new Date(1798106400123), reached: 'tell' })
  })

  it.each([
    ['no cookies', null],
    ['none of them', 'theme=1798106400123.tell'],
    ['a longer name', `x${TOUR_COOKIE}=1798106400123.tell`],
    ['an unknown step', `${TOUR_COOKIE}=1798106400123.win`],
    ['no time', `${TOUR_COOKIE}=.tell`],
    ['words', `${TOUR_COOKIE}=<script>`],
  ])('is not there for %s', (_, cookies) => {
    expect(readTourMark(cookies)).toBeNull()
  })
})
