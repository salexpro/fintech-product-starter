import { describe, expect, it } from 'vitest'

import { attentionItems } from './attention'
import type { OpsOverview } from './overview-query'

const NOW = new Date('2026-03-02T12:00:00.000Z')
const HOUR = 60 * 60 * 1000
const ago = (hours: number) => new Date(+NOW - hours * HOUR).toISOString()

const STOP_IS_OFF = { on: false, changedAt: null }

/** What a role that reads everything gets when nothing waits. */
const nothing = {
  alerts: { platform: [] },
  identityReviews: { waiting: 0, oldestAt: null },
  businessReviews: { waiting: 0, oldestAt: null },
  holds: { open: 0, oldestAt: null },
  travelRuleReviews: { waiting: 0, oldestAt: null },
  approvals: { waiting: 0, oldestAt: null },
  transfers: { parked: 0, oldestParkedAt: null, otherStuck: 0 },
  outbox: { dead: 0, oldestAt: null },
  orders: { stuck: 0, oldestAt: null },
  conversions: { stuck: 0, oldestAt: null },
  reconciliation: { openBreaks: 0, oldestAt: null, importProblem: null },
  ledger: { stuck: 0 },
  emergencyStop: STOP_IS_OFF,
} satisfies OpsOverview

const itemsOf = (patch: Partial<OpsOverview>) =>
  attentionItems({ ...nothing, ...patch }, NOW)

const alert = (
  check: string,
  patch: Partial<NonNullable<OpsOverview['alerts']>['platform'][number]> = {}
) => ({
  id: `a1e27000-0000-4000-8000-${check.padStart(12, '0')}`,
  check,
  severity: 'now' as const,
  title: `The title of ${check}`,
  openedAt: ago(2),
  ...patch,
})

const alerts = (...platform: ReturnType<typeof alert>[]) => ({ platform })

describe('attentionItems: what is in the list', () => {
  it('has a line for each queue with something in it, and where it leads', () => {
    const items = itemsOf({
      identityReviews: { waiting: 3, oldestAt: ago(3) },
      businessReviews: { waiting: 1, oldestAt: ago(1) },
      holds: { open: 4, oldestAt: ago(5) },
      travelRuleReviews: { waiting: 2, oldestAt: ago(6) },
      approvals: { waiting: 5, oldestAt: ago(7) },
      transfers: { parked: 6, oldestParkedAt: ago(0.5), otherStuck: 0 },
      outbox: { dead: 7, oldestAt: ago(8) },
      orders: { stuck: 8, oldestAt: ago(9) },
      conversions: { stuck: 9, oldestAt: ago(10) },
      reconciliation: {
        openBreaks: 10,
        oldestAt: ago(11),
        importProblem: null,
      },
      ledger: { stuck: 11 },
    })
    expect(
      Object.fromEntries(
        items.map(({ name, count, href }) => [name, [count, href]])
      )
    ).toEqual({
      'Differences in the ledger': [11, '/ops/ledger'],
      'Stuck conversions': [9, '/ops/conversions'],
      'Stuck orders': [8, '/ops/orders'],
      'Dead events': [7, '/ops/outbox'],
      'Differences with the bank': [10, '/ops/reconciliation?view=breaks'],
      Approvals: [5, '/ops/approvals'],
      'Travel Rule reviews': [2, '/ops/travel-rule'],
      Holds: [4, '/ops/holds'],
      'Identity reviews': [3, '/ops/kyc'],
      'Business reviews': [1, '/ops/kyb'],
      'Parked transfers': [6, '/ops/transfers'],
    })
    // Each says in a sentence why it is there
    for (const { name, why } of items) expect(why, name).toMatch(/^[A-Z].+\.$/)
  })

  it('leaves out a queue that is empty, and one the roles do not read', () => {
    expect(itemsOf({})).toEqual([])
    expect(attentionItems({ emergencyStop: STOP_IS_OFF }, NOW)).toEqual([])
  })

  it('opens the list that has them all when other transfers are stuck too', () => {
    const [parked] = itemsOf({
      transfers: { parked: 2, oldestParkedAt: ago(0.5), otherStuck: 0 },
    })
    expect(parked).toMatchObject({
      name: 'Parked transfers',
      count: 2,
      href: '/ops/transfers',
    })

    const [stuck] = itemsOf({
      transfers: { parked: 2, oldestParkedAt: ago(0.5), otherStuck: 3 },
    })
    expect(stuck).toMatchObject({
      name: 'Stuck transfers',
      count: 5,
      href: '/ops/transfers?view=stuck',
      // Nothing says since when the others are, so no age stands for all,
      // and an alert about them is told at once
      since: null,
      urgency: 'urgent',
    })
  })

  it('says why no bank statement comes in, and leaves it to the alert once there is one', () => {
    const late = {
      openBreaks: 0,
      oldestAt: null,
      importProblem: 'refused' as const,
    }
    expect(itemsOf({ reconciliation: late })).toEqual([
      {
        id: 'statements',
        name: 'Bank statements do not come in',
        why: 'The last one did not pass its checks, and the next ones wait.',
        count: null,
        since: null,
        urgency: 'urgent',
        href: '/ops/reconciliation',
      },
    ])
    expect(
      itemsOf({
        reconciliation: { ...late, importProblem: 'no_statement' },
      })
    ).toMatchObject([{ why: 'None has come for more than 36 hours.' }])

    const said = itemsOf({
      reconciliation: late,
      alerts: alerts(alert('statements_late', { severity: 'today' })),
    })
    expect(said.map(({ name }) => name)).toEqual([
      'The title of statements_late',
    ])
  })
})

describe('attentionItems: the alerts', () => {
  it('names each with since when, how urgent it is, and no count', () => {
    const items = itemsOf({
      alerts: alerts(
        alert('flow_quiet', { severity: 'today', openedAt: ago(9) }),
        alert('ledger_off')
      ),
    })
    expect(items).toMatchObject([
      {
        name: 'The title of ledger_off',
        count: null,
        since: new Date(ago(2)),
        urgency: 'now',
        href: '/ops/alerts',
      },
      {
        name: 'The title of flow_quiet',
        count: null,
        since: new Date(ago(9)),
        urgency: 'urgent',
        href: '/ops/alerts',
      },
    ])
  })

  it('leaves the emergency stop to its banner, and names other work that stopped', () => {
    const stopped = { alerts: alerts(alert('work_stopped')) }
    expect(
      itemsOf({
        ...stopped,
        emergencyStop: { on: true, changedAt: ago(1) },
      })
    ).toEqual([])
    expect(itemsOf(stopped)).toHaveLength(1)
  })
})

describe('attentionItems: the order', () => {
  const names = (patch: Partial<OpsOverview>) =>
    itemsOf(patch).map(({ name, urgency }) => `${urgency}: ${name}`)

  it('has the most urgent first, and the oldest first among those', () => {
    expect(
      names({
        identityReviews: { waiting: 1, oldestAt: ago(100) },
        holds: { open: 1, oldestAt: ago(30) },
        approvals: { waiting: 1, oldestAt: ago(2) },
        orders: { stuck: 1, oldestAt: ago(40) },
        alerts: alerts(alert('ledger_off', { openedAt: ago(1) })),
      })
    ).toEqual([
      'now: The title of ledger_off',
      'urgent: Stuck orders',
      'urgent: Holds',
      // Nobody is told when a review is late, so its age does not make it urgent
      'waiting: Identity reviews',
      'waiting: Approvals',
    ])
  })

  it('calls a queue urgent when an alert would, and not before', () => {
    // A day for a decision, an hour for a transfer
    expect(names({ holds: { open: 1, oldestAt: ago(23.9) } })).toEqual([
      'waiting: Holds',
    ])
    expect(names({ holds: { open: 1, oldestAt: ago(24.1) } })).toEqual([
      'urgent: Holds',
    ])
    expect(
      names({
        transfers: { parked: 1, oldestParkedAt: ago(1.1), otherStuck: 0 },
      })
    ).toEqual(['urgent: Parked transfers'])
  })
})
