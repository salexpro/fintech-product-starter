import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { handlerPausedSwitch, OUTBOX_PAUSED_SWITCH } from '../outbox/events'
import { IMPORT_PROBLEMS } from '../reconciliation/statement'
import {
  ALERT_CHECKS,
  DECISION_QUEUES,
  FLOWS,
  GIVEN_UP_QUEUES,
  LEDGER_PROBLEMS,
  LEDGER_PROOFS,
  type Problem,
} from './checks'
import { ALERT_MESSAGE_KINDS, messageText, wordsFor } from './words'

const AT = new Date('2026-12-23T09:12:00Z')
const NOW = new Date('2026-12-23T15:27:00Z')
const LINK = 'https://app.example.org/ops/alerts'

/** One of every problem there can be. */
const EVERY: Problem[] = [
  {
    check: 'work_stopped',
    subject: OUTBOX_PAUSED_SWITCH,
    since: AT,
    facts: {},
  },
  {
    check: 'work_stopped',
    subject: handlerPausedSwitch('transfer.cleared'),
    since: AT,
    facts: {},
  },
  {
    check: 'job_failing',
    subject: 'transfers.status_checks',
    since: AT,
    facts: {},
  },
  ...[true, false].map((neverRan): Problem => ({
    check: 'schedule_late',
    subject: 'schedule',
    since: AT,
    facts: { neverRan },
  })),
  ...FLOWS.flatMap((subject) =>
    [1, 6].map((hours): Problem => ({
      check: 'flow_quiet',
      subject,
      since: AT,
      facts: { hours, before: [17, 15, 19, 16] },
    }))
  ),
  ...LEDGER_PROBLEMS.map((subject): Problem => ({
    check: 'ledger_off',
    subject,
    since: null,
    facts: {},
  })),
  ...LEDGER_PROOFS.map((proof): Problem => ({
    check: 'ledger_unproven',
    subject: 'ledger',
    since: AT,
    facts: { proof },
  })),
  { check: 'work_failed', subject: 'events', since: null, facts: {} },
  {
    check: 'work_behind',
    subject: 'events',
    since: null,
    facts: { limitMs: 60 * 60_000 },
  },
  ...GIVEN_UP_QUEUES.map((subject): Problem => ({
    check: 'money_waiting',
    subject,
    since: null,
    facts: {},
  })),
  ...DECISION_QUEUES.map((subject): Problem => ({
    check: 'money_waiting',
    subject,
    since: null,
    facts: { limitMs: 24 * 60 * 60_000 },
  })),
  ...IMPORT_PROBLEMS.map((subject): Problem => ({
    check: 'statements_late',
    subject,
    since: null,
    facts: { lastSequence: 41 },
  })),
]

const say = (problem: Problem, change: object = {}) =>
  messageText({
    kind: 'opened',
    problem,
    openedAt: AT,
    isTaken: false,
    now: NOW,
    link: LINK,
    ...change,
  })

describe('the words of an alert', () => {
  it('are there for every check', () => {
    expect(new Set(EVERY.map(({ check }) => check))).toEqual(
      new Set(ALERT_CHECKS)
    )
  })

  it.each(EVERY.map((problem) => [JSON.stringify(problem), problem] as const))(
    'are whole sentences, safe for a chat: %s',
    (_, problem) => {
      const { title, detail, todo, over } = wordsFor(problem)
      expect(title).toMatch(/^[A-Z].*[^.]$/)
      for (const text of [detail, todo, over]) {
        expect(text).toMatch(/^[A-Z0-9].*\.$/)
      }
      for (const kind of ALERT_MESSAGE_KINDS) {
        const text = say(problem, { kind })
        // Slack reads these three as markup, and nothing is left to fill in
        expect(text).not.toMatch(/[<>&]|undefined|null|NaN|\$\{| {2}/)
        expect(text.endsWith(`\n${LINK}`)).toBe(true)
      }
    }
  )

  it('send somebody to a screen of the console', () => {
    for (const { screen } of EVERY.map(wordsFor)) {
      const [path] = screen.split('?')
      const page = new URL(`../../app/(ops)${path}/page.tsx`, import.meta.url)
      expect(existsSync(page), screen).toBe(true)
    }
  })

  it('read as a person would say them', () => {
    expect(say(EVERY[0])).toBe(
      `Now: Background work is stopped.
The emergency stop has been on since 23 Dec, 09:12 UTC. No deposit, payout or order moves on until it is off.
Turn it off in the outbox, once what it was turned on for is solved.
${LINK}`
    )
    const quiet = EVERY.find(
      (problem) =>
        problem.check === 'flow_quiet' &&
        problem.subject === 'bank_withdrawals' &&
        problem.facts.hours === 6
    )!
    expect(say(quiet)).toBe(
      `Now: Withdrawals to banks have stopped.
Nothing has come through since 23 Dec, 09:12 UTC. In the same 6 hours of the last 4 weeks, at least 17, 15, 19 and 16 came through.
Ask the provider whether it has a problem. Then look at the newest ones in the list, and see where they stop.
${LINK}`
    )
  })

  it('have no number of a record or an amount, but for what is usual in a flow', () => {
    for (const problem of EVERY) {
      const words = Object.values(wordsFor({ ...problem, size: 7 })).join(' ')
      const others = words
        .replaceAll(/\d+ (hours?|days?|minutes?|weeks)/g, '')
        .replaceAll('23 Dec, 09:12 UTC', '')
        .replaceAll('17, 15, 19 and 16', '')
      expect(others).not.toMatch(/\d/)
    }
  })

  it('never say since when a customer waits', () => {
    const about = EVERY.filter(({ check }) =>
      ['money_waiting', 'work_failed', 'work_behind'].includes(check)
    )
    expect(about).toHaveLength(9)
    for (const problem of about) {
      expect(wordsFor({ ...problem, since: AT }).detail).not.toMatch(/ since /)
    }
  })

  it('say when one goes on, and whether somebody has it', () => {
    expect(say(EVERY[0], { kind: 'reminder' })).toMatch(
      /^Still open after 6 hours: Background work is stopped\. Nobody has taken it\.\n/
    )
    expect(say(EVERY[0], { kind: 'reminder', isTaken: true })).toMatch(
      /Somebody has taken it\.\n/
    )
  })

  it('say when there is much more of it', () => {
    const grown = { kind: 'reminder', hasGrown: true }
    const waiting = EVERY.find(({ subject }) => subject === 'transfers')!
    expect(say(waiting, grown)).toBe(
      `Worse after 6 hours: Transfers wait for a person. Nobody has taken it.
There is much more of it than before.
At least one is parked or stuck, and does not go on by itself.
Open each one. Its page says what holds it and what to do.
${LINK}`
    )
  })

  it('are there for what another version of the app found', () => {
    const others = [
      { check: 'flow_quiet', subject: 'card_payments' },
      { check: 'money_waiting', subject: 'refunds' },
      { check: 'moon_full', subject: 'moon' },
      { check: 'ledger_off', subject: 'on_fire' },
      { check: 'statements_late', subject: 'on_strike' },
    ].map((one) => ({ ...one, since: null, facts: {} }) as unknown as Problem)
    for (const problem of others) {
      expect(say(problem)).toMatch(/^(Now|Today): Something this version/)
      expect(say(problem, { kind: 'closed' })).toBe(
        `Over after 6 hours. This version of the app does not watch it.\n${LINK}`
      )
    }
  })

  it('are there for facts that another version wrote in its own way', () => {
    for (const known of EVERY) {
      const problem = { ...known, facts: {} } as Problem
      expect(say(problem)).not.toMatch(/undefined|NaN/)
    }
    const flow = EVERY.find(({ check }) => check === 'flow_quiet')!
    expect(say({ ...flow, facts: {} } as Problem)).toMatch(
      /^Now: Something this version/
    )
  })

  it('say when it is over', () => {
    expect(say(EVERY[0], { kind: 'closed' })).toBe(
      `Over after 6 hours. Background work runs again.\n${LINK}`
    )
  })
})
