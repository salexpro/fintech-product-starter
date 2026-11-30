import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestDb, type TestDb } from '~test/setup/test-db'

import type { Executor } from './client'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

/**
 * The tables that have a version column and no trigger that bumps it.
 * A row version counts only when the database counts it (see
 * rowVersion() in schema/columns.ts), so each of these is a mistake.
 */
async function versionedTablesWithoutTrigger(db: Executor) {
  const { rows } = await db.execute<{ name: string }>(sql`
    SELECT c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = current_schema()
       AND c.relkind IN ('r', 'p')
       AND a.attname = 'version'
       AND NOT a.attisdropped
       AND NOT EXISTS (
         SELECT 1
           FROM pg_trigger g
          WHERE g.tgrelid = c.oid
            AND g.tgfoid = 'bump_row_version'::regproc
            AND g.tgenabled <> 'D'
            -- FOR EACH ROW (1), BEFORE (2), UPDATE (16)
            AND g.tgtype & (1 | 2 | 16) = (1 | 2 | 16)
       )
     ORDER BY c.relname
  `)
  return rows.map((row) => row.name)
}

describe('row versions', () => {
  it('are bumped by the database on every table that has one', async () => {
    // Passes with no versioned table at all. A flow that adds one
    // without attach_row_version in its migration makes it fail.
    expect(await versionedTablesWithoutTrigger(t.db)).toEqual([])
  })

  it('are checked: a table with a version and no trigger is named, and passes once the trigger is on', async () => {
    await t.db.execute(sql`
      CREATE TABLE probe_unversioned (
        id integer PRIMARY KEY,
        version integer NOT NULL DEFAULT 1
      )
    `)
    expect(await versionedTablesWithoutTrigger(t.db)).toEqual([
      'probe_unversioned',
    ])

    await t.db.execute(sql`SELECT attach_row_version('probe_unversioned')`)
    expect(await versionedTablesWithoutTrigger(t.db)).toEqual([])

    // Attaching twice changes nothing
    await t.db.execute(sql`SELECT attach_row_version('probe_unversioned')`)
    const { rows } = await t.db.execute<{ name: string }>(sql`
      SELECT tgname AS name FROM pg_trigger
       WHERE tgrelid = 'probe_unversioned'::regclass AND NOT tgisinternal
    `)
    expect(rows).toEqual([{ name: 'probe_unversioned_row_version' }])

    await t.db.execute(sql`INSERT INTO probe_unversioned (id) VALUES (1)`)
    await t.db.execute(
      sql`UPDATE probe_unversioned SET version = 7 WHERE id = 1`
    )
    const { rows: after } = await t.db.execute<{ version: number }>(
      sql`SELECT version FROM probe_unversioned WHERE id = 1`
    )
    expect(after).toEqual([{ version: 2 }])
  })

  it.each([
    ['has no version column', 'id integer PRIMARY KEY'],
    ['has a version that is text', 'id integer PRIMARY KEY, version text'],
    [
      'has a version that may be null',
      'id integer PRIMARY KEY, version integer',
    ],
  ])('cannot be attached to a table that %s', async (_, columns) => {
    const name = `probe_${Math.random().toString(36).slice(2, 10)}`
    await t.db.execute(sql.raw(`CREATE TABLE ${name} (${columns})`))
    await expect(
      t.db.execute(sql`SELECT attach_row_version(${name})`)
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        code: '42703',
        message: expect.stringMatching(
          /has no version column that is an integer and not null/
        ),
      }),
    })
  })
})
