import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  createWorld,
  moneyFlows,
  type MoneyFlow,
  type World,
} from '~test/support/money-flows'

// Two transactions that take the same two locks in another order wait for
// each other for ever. docs/ledger.md says in which order everything takes
// them, and here the flows run with every lock of every transaction written
// down. A deadlock needs bad luck to show. A wrong order does not.

/** The rows that are locked, in the order of docs/ledger.md. */
const ORDER = [
  ['transfers', 'screening_holds', 'orders', 'conversions'],
  ['customers'],
  ['approval_requests'],
  ['withdrawal_destinations'],
  ['ledger_balances'],
]
const placeOf = (table: string) =>
  ORDER.findIndex((tables) => tables.includes(table))

let t: TestDb
let world: World

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  world = await createWorld(t)
})

afterAll(async () => {
  world.close()
  await t.close()
})

/** The tables each transaction locked rows of while `work` ran, in turn. */
async function locksOf(work: () => Promise<void>): Promise<string[][]> {
  const all: string[][] = []
  const open = new Map<Client, string[]>()
  const query = Client.prototype.query
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const [first] = args as [string | { text?: string }]
    const text = typeof first === 'string' ? first : (first?.text ?? '')
    if (/^begin/i.test(text)) {
      const locked: string[] = []
      open.set(this, locked)
      all.push(locked)
    } else if (/ for (?:no key )?(?:update|share)\b/i.test(text)) {
      const table = /\bfrom "(\w+)"/.exec(text)?.[1] ?? ''
      const locked = open.get(this)
      // A row that is held already is not waited for again
      if (placeOf(table) >= 0 && !locked?.includes(table)) locked?.push(table)
    }
    return (query as (...rest: unknown[]) => unknown).apply(this, args)
  } as typeof query)
  try {
    await work()
    return all
  } finally {
    spy.mockRestore()
  }
}

const settledByTwo = moneyFlows['a parked withdrawal that two of staff settle']
const approved = moneyFlows['a send that staff try again, then approve']
const FLOWS: Record<string, MoneyFlow> = {
  ...moneyFlows,
  'a send that two of staff approve': {
    ...approved,
    secondPerson: true,
    // After the one who asks, the one who approves the request
    then: [
      ...approved.then!,
      { ...settledByTwo.then!.at(-1)!, when: 'in review' },
    ],
  },
}

describe('the order of locks', () => {
  it.each([
    'a deposit the bank sends back later',
    'a held withdrawal that staff release',
    'a parked withdrawal that two of staff settle',
    'a send',
    'a send that two of staff approve',
    'a send whose address the customer removes',
    'a sell that fills in part, which the customer cancels',
    'a mint',
  ])('is that of the docs in %s', async (name) => {
    const taken = await locksOf(async () => {
      await world.run(FLOWS[name])
    })
    const places = taken.map((tables) => tables.map(placeOf))
    // Something was watched: the record and its customer, at the hand-over
    expect(places).toContainEqual(expect.arrayContaining([0, 1]))
    expect(
      taken.filter((_, index) =>
        places[index].some((place, at) => place < (places[index][at - 1] ?? 0))
      )
    ).toEqual([])
  })
})
