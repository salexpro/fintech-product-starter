import { describe, expect, it } from 'vitest'

import { TOUR_STEPS, type TourSay } from '~domain/demo/tour'

import { TOUR_CARDS, TOUR_INTRO, TOUR_TITLE } from './steps'
import {
  namesIn,
  TOUR_END_WAYS,
  TOUR_PEOPLE,
  TOUR_TARGETS,
  TOUR_WAYS,
  TOUR_WORDS,
} from './words'

const plain = (words: string) => words.replaceAll('**', '')
const says = Object.entries(TOUR_WORDS) as [TourSay, string][]

/** Everything the tour says, on the demo page and in the bar. */
const everything = [
  ...Object.values(TOUR_WORDS),
  ...Object.values(TOUR_WAYS),
  ...Object.values(TOUR_END_WAYS),
  ...Object.values(TOUR_PEOPLE),
  ...TOUR_CARDS.flatMap(({ title, what }) => [title, what]),
  TOUR_INTRO,
  TOUR_TITLE,
]

describe('the words of the tour', () => {
  it.each(says)('%s: two or three short sentences', (_, words) => {
    const sentences = plain(words).match(/[^.]+(?:\.\d+[^.]*)*\./g) ?? []
    expect(plain(words)).toMatch(/^[A-Z].*\.$/)
    expect(sentences.length).toBeLessThanOrEqual(3)
    for (const sentence of sentences) {
      expect(sentence.trim().split(' ').length).toBeLessThanOrEqual(19)
    }
    // Three lines on a phone, at most
    expect(plain(words).length).toBeLessThanOrEqual(135)
  })

  it('are plain: no dash, no exclamation mark, no bold left open', () => {
    for (const words of everything) {
      expect(words).not.toMatch(/[–—!]| - /)
      expect(words.split('**').length % 2, words).toBe(1)
    }
  })

  it('put in bold what the visitor finds on the screen, in the order to press it', () => {
    expect(namesIn(TOUR_WORDS['send.form'])).toEqual([
      'To an address',
      '25.00',
      'Watched wallet',
      'Send',
    ])
    expect(namesIn(TOUR_WORDS['decide.release'])).toEqual([
      'Release',
      'False match',
    ])
    expect(namesIn(TOUR_WORDS['decide.ask'])).toEqual(['Ask to release'])
    expect(namesIn(TOUR_WORDS['decide.agree'])).toEqual(['Approve'])
  })

  it('scroll to something the words name, wherever they name something to press', () => {
    for (const [say, { name }] of Object.entries(TOUR_TARGETS)) {
      if (say.startsWith('end.') || say === 'send.unstopped') continue
      expect(namesIn(TOUR_WORDS[say as TourSay]), say).toContain(name)
    }
    for (const say of ['decide.release', 'decide.ask', 'decide.agree'] as const)
      expect(TOUR_TARGETS[say], say).toBeDefined()
  })

  it('say of each wait how long it is', () => {
    expect(TOUR_WORDS['tell.waiting']).toMatch(/within half a minute/)
    expect(TOUR_WORDS['book.waiting']).toMatch(/within half a minute/)
    expect(TOUR_WORDS.paused).toMatch(/within ten minutes/)
  })

  it('end by saying what the payment went through', () => {
    expect(TOUR_WORDS['end.left']).toBe(
      'That was one payment: stopped, decided, sent and booked. **Postings** shows where the money went.'
    )
    // On any other page there are no postings to point at
    expect(namesIn(TOUR_WORDS['end.left_away'])).toEqual([])
  })
})

describe('the tour on the demo page', () => {
  it('has a card for every step, in order', () => {
    expect(TOUR_CARDS.map(({ step }) => step)).toEqual(TOUR_STEPS)
  })

  it('is short enough to scan', () => {
    for (const { title, what } of TOUR_CARDS) {
      expect(title.length, title).toBeLessThanOrEqual(20)
      expect(plain(what).split(' ').length, title).toBeLessThanOrEqual(20)
    }
  })

  it('names on a card what the bar names in that step', () => {
    const named = Object.values(TOUR_WORDS).flatMap(namesIn)
    for (const { what } of TOUR_CARDS) {
      for (const name of namesIn(what)) expect(named).toContain(name)
    }
  })

  it('says how long it takes, and not less than its steps and waits add up to', () => {
    const minutes = { two: 2, three: 3, four: 4, five: 5, six: 6 }
    const named = /^A (\w+)-minute tour$/.exec(TOUR_TITLE)?.[1] as
      keyof typeof minutes | undefined
    expect(named && minutes[named], TOUR_TITLE).toBeDefined()
    // Each wait the cards name, and about 30 seconds to read a step and
    // do it
    const waits = TOUR_CARDS.filter(({ what }) =>
      what.includes('within half a minute')
    ).length
    expect(waits).toBe(2)
    const seconds = waits * 30 + TOUR_CARDS.length * 30
    expect(minutes[named!] * 60).toBeGreaterThanOrEqual(seconds)
  })
})
