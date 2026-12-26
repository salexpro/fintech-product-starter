import { getAuthTables } from 'better-auth/db'
import { getTableColumns, getTableName } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import type { Db } from '~server/db/client'
import {
  authAccount,
  authPasskey,
  authRateLimit,
  authSession,
  authTwoFactor,
  authUser,
  authVerification,
} from '~server/db/schema'

import { createBetterAuth } from './auth'

// The auth_ tables are written by hand, in this repo's migrations, and
// read by Better Auth. This test asks the installed version which
// models and fields it expects with this configuration, and checks that
// every one has a column. An upgrade that adds a field fails here, with
// the name of the field, instead of at the first sign-in.

const tables: Record<string, PgTable> = {
  user: authUser,
  session: authSession,
  account: authAccount,
  verification: authVerification,
  twoFactor: authTwoFactor,
  passkey: authPasskey,
  rateLimit: authRateLimit,
}

// Nothing here connects: the instance is only asked for its options
const auth = createBetterAuth({
  db: {} as Db,
  secret: 'test-only-test-only-test-only-test-only',
  baseUrl: 'http://localhost:3000',
  signUpEnabled: false,
})

const expected = getAuthTables(auth.options)

/** What a Better Auth field type is stored as in Postgres. */
const columnTypes: Record<string, string[]> = {
  string: ['PgText'],
  boolean: ['PgBoolean'],
  date: ['PgTimestamp'],
  number: ['PgInteger', 'PgBigInt53'],
}

describe('the auth_ tables and what Better Auth expects', () => {
  it('has a table for every model, under the auth_ prefix', () => {
    expect(Object.keys(expected).sort()).toEqual(Object.keys(tables).sort())
    for (const table of Object.values(tables)) {
      expect(getTableName(table)).toMatch(/^auth_/)
    }
  })

  it.each(Object.keys(expected))(
    '%s: every field has a column of the right kind',
    (model) => {
      const columns = getTableColumns(tables[model])
      expect(columns.id, `${model}.id`).toBeDefined()

      for (const [field, attributes] of Object.entries(
        expected[model].fields
      )) {
        const column = columns[field]
        expect(column, `${model}.${field} has no column`).toBeDefined()
        expect(
          columnTypes[String(attributes.type)],
          `${model}.${field} is a ${String(attributes.type)}, stored as ${column.columnType}`
        ).toContain(column.columnType)
        // A field Better Auth may leave out needs a default or must be
        // allowed to be empty
        if (attributes.required === false) {
          expect(
            !column.notNull || column.hasDefault,
            `${model}.${field} is optional and has no default`
          ).toBe(true)
        }
      }
    }
  )

  it('has no column Better Auth does not know, apart from the id', () => {
    for (const [model, table] of Object.entries(tables)) {
      const known = new Set(['id', ...Object.keys(expected[model].fields)])
      const extra = Object.keys(getTableColumns(table)).filter(
        (column) => !known.has(column)
      )
      expect(extra, model).toEqual([])
    }
  })
})
