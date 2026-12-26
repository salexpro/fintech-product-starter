import { expect, it } from 'vitest'

import { givenServers, TIGERBEETLE, valueAt } from './bench-servers'

it('takes its servers from settings of its own, and never from those of the app', () => {
  const app = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://app@db.example.org/app',
    TIGERBEETLE_ADDRESSES: '10.0.0.1:3001',
  } as const
  expect(givenServers(app)).toEqual({})
  expect(
    givenServers({
      ...app,
      BENCH_DATABASE_URL: 'postgres://bench@127.0.0.1/postgres',
      BENCH_TIGERBEETLE_ADDRESSES: '127.0.0.1:3001',
    })
  ).toEqual({
    databaseUrl: 'postgres://bench@127.0.0.1/postgres',
    tigerBeetleAddresses: '127.0.0.1:3001',
  })
})

it('does not measure a TigerBeetle in its development mode', () => {
  expect(Object.values(TIGERBEETLE).join()).not.toContain('--development')
})

it('takes the middle of an even number of rounds, and not the better one', () => {
  expect(valueAt([4, 1])).toBe(2.5)
  expect(valueAt([5, 1, 3])).toBe(3)
  expect(valueAt([7])).toBe(7)
  expect(valueAt([0, 10, 20, 30, 40], 0.75)).toBe(30)
})
