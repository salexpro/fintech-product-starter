import { describe, expect, it } from 'vitest'

import { EnvError } from '~lib/env'
import { parseServerEnv } from '~server/env'

import {
  databaseHost,
  demoPeoplePlace,
  isDatabaseOnThisMachine,
} from './where-people-go'

describe('isDatabaseOnThisMachine', () => {
  it.each([
    'postgres://acme:acme@localhost:5432/acme',
    'postgres://acme:acme@LOCALHOST/acme',
    'postgresql://acme:acme@127.0.0.1:55476/acme',
    'postgres://acme:acme@[::1]:5432/acme',
    'postgres://localhost/acme',
    // The query's host wins, as it does for the Postgres client
    'postgres://acme:acme@db.example.org:5432/acme?host=localhost',
  ])('is true for %s', (url) => {
    expect(isDatabaseOnThisMachine(url)).toBe(true)
  })

  it.each([
    'postgres://acme:acme@db.example.org:5432/acme',
    'postgres://acme:acme@pooler.example.net:6543/acme?sslmode=require',
    // A name that only starts or ends like a local one
    'postgres://acme:acme@localhost.example.org/acme',
    'postgres://acme:acme@mylocalhost/acme',
    // Other loopback addresses and sockets are not on the list
    'postgres://acme:acme@127.0.0.2:5432/acme',
    'postgres://acme:acme@0.0.0.0:5432/acme',
    'postgres://acme:acme@localhost/acme?host=/var/run/postgresql',
    // The query's host wins the other way too
    'postgres://acme:acme@localhost:5432/acme?host=db.example.org',
    // Nothing to read
    'postgres:///acme',
    'not a connection string',
    '',
  ])('is false for %j', (url) => {
    expect(isDatabaseOnThisMachine(url)).toBe(false)
  })
})

describe('databaseHost', () => {
  it('reads the host without brackets, in lowercase', () => {
    expect(databaseHost('postgres://u:p@[::1]:5432/x')).toBe('::1')
    expect(databaseHost('postgres://u:p@DB.Example.org/x')).toBe(
      'db.example.org'
    )
    expect(databaseHost('nonsense')).toBeNull()
  })
})

describe('demoPeoplePlace', () => {
  const remote = 'postgres://acme:acme@db.example.org:5432/acme'

  it('allows a database on this machine, in any NODE_ENV', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(
        demoPeoplePlace(
          parseServerEnv({
            NODE_ENV,
            DATABASE_URL: 'postgres://acme:acme@127.0.0.1:5432/acme',
          })
        )
      ).toBe('this machine')
    }
  })

  it('allows the local fallback of development', () => {
    expect(demoPeoplePlace(parseServerEnv({}))).toBe('this machine')
  })

  it('refuses a database elsewhere outside demo mode, in development too', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      for (const DEMO_MODE of [undefined, 'off']) {
        expect(
          demoPeoplePlace(
            parseServerEnv({ NODE_ENV, DEMO_MODE, DATABASE_URL: remote })
          )
        ).toBeNull()
      }
    }
  })

  it('allows a database elsewhere in demo mode', () => {
    expect(
      demoPeoplePlace(
        parseServerEnv({
          NODE_ENV: 'production',
          DEMO_MODE: 'on',
          DATABASE_URL: remote,
        })
      )
    ).toBe('demo mode')
  })

  it('throws the settings error when production names no database', () => {
    expect(() =>
      demoPeoplePlace(parseServerEnv({ NODE_ENV: 'production' }))
    ).toThrow(EnvError)
  })
})
