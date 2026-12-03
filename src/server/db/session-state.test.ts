import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The app keeps nothing on a database session, so it runs behind a
 * pooler in transaction mode, which a hosted, serverless Postgres puts
 * in front (see docs/deploy.md). Such a pooler lends a server connection
 * for one transaction, or one statement outside a transaction, and then
 * to someone else. What a session holds after that is lost to the code
 * that set it, and leaks to whoever gets the connection next.
 *
 * This reads the source for the ways to leave something on a session.
 * src/server/db/pooler.integration.test.ts runs the app's database work
 * through a stand-in for such a pooler and looks at the sessions after.
 *
 * Tests are not read: they talk to their own database directly. Nor are
 * the migrations: they run through the direct connection (docs/deploy.md).
 */

interface SessionStateRule {
  name: string
  pattern: RegExp
  instead: string
}

/**
 * A string or an sql`` template whose text starts with a statement:
 * its keyword, then what has to follow for it to be SQL and not a
 * sentence such as "Set up an authenticator app".
 */
const statement = (keyword: string, rest: string) =>
  new RegExp(String.raw`(?:sql\x60|['"\x60])\s*${keyword}\s+${rest}`, 'i')

/** A name, as SQL writes a setting, a channel or a statement. */
const NAME = String.raw`(?:"[^"]+"|[a-z_][a-z0-9_.]*)`

/** The end of a statement: a semicolon, or the end of the string. */
const END = String.raw`\s*(?:;|['"\x60]|\$\{)`

const SESSION_STATE_RULES: readonly SessionStateRule[] = [
  {
    name: 'a session-level advisory lock',
    pattern: /\bpg_(?:try_)?advisory_(?:lock|unlock)(?:_shared|_all)?\s*\(/i,
    instead: 'pg_advisory_xact_lock, which ends with the transaction',
  },
  {
    name: 'LISTEN or UNLISTEN',
    pattern: statement('(?:UN)?LISTEN', `(?:\\*|${NAME})${END}`),
    instead: 'a poll, or the outbox',
  },
  {
    name: 'listening for notifications',
    pattern: /\.on\(\s*['"]notification['"]/,
    instead: 'a poll, or the outbox',
  },
  {
    name: 'SET outside a transaction',
    pattern: new RegExp(
      [
        // SET name = value, SET name TO value, SET SESSION ...
        statement(
          'SET',
          String.raw`(?!LOCAL\b|TRANSACTION\b|CONSTRAINTS\b)(?:SESSION\s+)?(?:${NAME}\s*(?:=|\bTO\b)|TIME\s+ZONE\b|ROLE\b|SCHEMA\b|NAMES\b)`
        ).source,
        statement('RESET', `(?:ALL|${NAME})${END}`).source,
      ].join('|'),
      'i'
    ),
    instead: 'SET LOCAL, or set_config(name, value, true), in the transaction',
  },
  {
    name: 'a setting for the whole session',
    pattern: /\bset_config\s*\([^)]*,\s*false\s*\)/i,
    instead: 'set_config(name, value, true), which ends with the transaction',
  },
  {
    name: 'a temporary table',
    pattern: /\bCREATE\s+(?:GLOBAL\s+|LOCAL\s+)?TEMP(?:ORARY)?\s+TABLE\b/i,
    instead: 'a common table expression, or a real table',
  },
  {
    name: 'a prepared statement by name',
    pattern: new RegExp(
      [
        statement('PREPARE', String.raw`${NAME}\s*(?:\(|\bAS\b)`).source,
        statement('EXECUTE', String.raw`${NAME}(?:\s*\(|${END})`).source,
        statement('DEALLOCATE', String.raw`(?:PREPARE\s+)?(?:ALL|${NAME})`)
          .source,
        String.raw`\.prepare\(`,
      ].join('|'),
      'i'
    ),
    instead: 'a plain query: the driver sends its parameters with it',
  },
]

/** The source without its comments, so that prose about a rule passes. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** The rules a piece of source breaks. */
function sessionStateIn(source: string): string[] {
  const code = withoutComments(source)
  return SESSION_STATE_RULES.filter((rule) => rule.pattern.test(code)).map(
    (rule) => `${rule.name}: use ${rule.instead}`
  )
}

const srcDir = fileURLToPath(new URL('../..', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'migrations' ? [] : sourceFiles(path)
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : []
  })
}

describe('the source', () => {
  const files = sourceFiles(srcDir)

  it('is found, the database code with it', () => {
    const names = files.map((file) =>
      relative(srcDir, file).split(sep).join('/')
    )
    expect(names).toContain('server/db/client.ts')
    expect(names).toContain('server/outbox/drain.ts')
    expect(files.length).toBeGreaterThan(200)
  })

  it.each(
    files.map((file) => [relative(srcDir, file).split(sep).join('/'), file])
  )('%s keeps nothing on a database session', (_name, file) => {
    expect(sessionStateIn(readFileSync(file, 'utf8'))).toEqual([])
  })
})

describe('the rules', () => {
  it.each([
    ['sql`SELECT pg_advisory_lock(${key})`', 'a session-level advisory lock'],
    [
      "client.query('SELECT pg_try_advisory_lock($1)', [1])",
      'a session-level advisory lock',
    ],
    ['sql`SELECT pg_advisory_unlock_all()`', 'a session-level advisory lock'],
    ["client.query('LISTEN outbox')", 'LISTEN or UNLISTEN'],
    ["client.on('notification', wake)", 'listening for notifications'],
    [
      "db.execute(sql`SET statement_timeout = '5s'`)",
      'SET outside a transaction',
    ],
    ['sql`\n  SET search_path TO app`', 'SET outside a transaction'],
    [
      "db.execute(sql.raw('SET SESSION lock_timeout = 100'))",
      'SET outside a transaction',
    ],
    ['sql`RESET lock_timeout`', 'SET outside a transaction'],
    ["client.query('SET TIME ZONE UTC')", 'SET outside a transaction'],
    ["client.query('EXECUTE find(1)')", 'a prepared statement by name'],
    [
      "sql`SELECT set_config('lock_timeout', '1s', false)`",
      'a setting for the whole session',
    ],
    ['sql`CREATE TEMP TABLE moves AS SELECT 1`', 'a temporary table'],
    ['sql`create temporary table moves (id int)`', 'a temporary table'],
    ['sql`PREPARE find AS SELECT 1`', 'a prepared statement by name'],
    [
      "db.select().from(users).prepare('find_user')",
      'a prepared statement by name',
    ],
  ])('refuses %s', (source, rule) => {
    expect(sessionStateIn(source).join('\n')).toContain(rule)
  })

  it.each([
    'sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`',
    "sql`SELECT set_config('lock_timeout', ${wait}, true)`",
    "tx.execute(sql`SET LOCAL lock_timeout = '1s'`)",
    'sql`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE`',
    'sql`UPDATE outbox_events SET status = ${status}`',
    'db.update(users).set({ name })',
    "detail: 'Set up an authenticator app first.'",
    "summary: 'Set the roles a user holds'",
    'label="Set aside until it ends"',
    "message: 'Execute the order at the next price'",
    '// SELECT pg_advisory_lock(1) would outlive the transaction',
    '/* a LISTEN would need a session */',
    'subscribe(listener: () => void)',
    "const label = 'Settings'",
  ])('lets %s through', (source) => {
    expect(sessionStateIn(source)).toEqual([])
  })
})
