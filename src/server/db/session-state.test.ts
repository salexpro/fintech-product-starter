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
  /** A pattern, or a check, over the source without its comments. */
  test: RegExp | ((code: string) => boolean)
  instead: string
}

/**
 * A statement in a string or an sql`` template: first in it, or after a
 * semicolon. Its keyword, then what has to follow for it to be SQL and
 * not a sentence such as "Set up an authenticator app".
 */
const statement = (keyword: string, rest: string) =>
  String.raw`(?:sql\x60|['"\x60]|;)\s*${keyword}\s+${rest}`

/** A name, as SQL writes a channel or a statement. */
const NAME = String.raw`(?:"[^"]+"|[a-z_][a-z0-9_.]*)`

/**
 * The name of a setting: with an underscore or a dot in it, as almost
 * every one has, or one of the few short ones. "demo" or "it" is not.
 */
const SETTING = String.raw`(?:"[^"]+"|[a-z]+[_.][a-z0-9_.]*|timezone|datestyle|intervalstyle|role|jit)`

/** The end of a statement: a semicolon, or the end of the string. */
const END = String.raw`\s*(?:;|['"\x60]|\$\{)`

const any = (...patterns: string[]) => new RegExp(patterns.join('|'), 'i')

/**
 * Whether a set_config call has anything but a literal `true` as its
 * third argument: with `false` it sets the value for the whole session,
 * and a value that is not written out could be false.
 */
function setConfigForSession(code: string): boolean {
  for (const match of code.matchAll(/\bset_config\s*\(/gi)) {
    let depth = 1
    let index = match.index + match[0].length
    const start = index
    while (index < code.length && depth > 0) {
      if (code[index] === '(') depth += 1
      if (code[index] === ')') depth -= 1
      index += 1
    }
    const args = code.slice(start, index - 1)
    // Split on the commas at the top level, outside ${...} and (...)
    const parts: string[] = []
    let level = 0
    let current = ''
    for (const char of args) {
      if (char === '(' || char === '{') level += 1
      if (char === ')' || char === '}') level -= 1
      if (char === ',' && level === 0) {
        parts.push(current)
        current = ''
      } else {
        current += char
      }
    }
    parts.push(current)
    if (parts.length !== 3 || !/^\s*true\s*$/i.test(parts[2])) return true
  }
  return false
}

const SESSION_STATE_RULES: readonly SessionStateRule[] = [
  {
    name: 'a session-level advisory lock',
    test: /\bpg_(?:try_)?advisory_(?:lock|unlock)(?:_shared|_all)?\s*\(/i,
    instead: 'pg_advisory_xact_lock, which ends with the transaction',
  },
  {
    name: 'LISTEN or UNLISTEN',
    test: any(statement('(?:UN)?LISTEN', `(?:\\*|${NAME})${END}`)),
    instead: 'a poll, or the outbox',
  },
  {
    name: 'listening for notifications',
    test: /\.on\(\s*['"]notification['"]/,
    instead: 'a poll, or the outbox',
  },
  {
    name: 'SET outside a transaction',
    test: (code) =>
      any(
        // SET name = value, SET name TO value, SET SESSION ...
        statement(
          'SET',
          String.raw`(?!LOCAL\b|TRANSACTION\b|CONSTRAINTS\b)(?:SESSION\s+)?(?:${SETTING}\s*(?:=|\bTO\b)|TIME\s+ZONE\s+\S|ROLE\s+${NAME}${END}|SESSION\s+AUTHORIZATION\b|(?:SCHEMA|NAMES)\s+')`
        ),
        statement('RESET', `${SETTING}${END}`),
        // sql.raw puts the text in as it is, so any SET built with it
        String.raw`sql\.raw\(\s*['"\x60]\s*(?:SET|RESET)\s+(?!LOCAL\b|TRANSACTION\b|CONSTRAINTS\b)`
      ).test(code) ||
      // RESET ALL in capitals: "Reset all" is a button
      new RegExp(statement('RESET', String.raw`ALL${END}`)).test(code),
    instead: 'SET LOCAL, or set_config(name, value, true), in the transaction',
  },
  {
    name: 'a setting for the whole session',
    test: setConfigForSession,
    instead: 'set_config(name, value, true), which ends with the transaction',
  },
  {
    name: 'a setting for every session',
    test: /\boptions\s*:\s*['"\x60]\s*-c\b|[?&]options=(?:-c|%2dc)/i,
    instead: 'set_config(name, value, true) in the transaction that needs it',
  },
  {
    name: 'a temporary table',
    test: any(
      String.raw`\bCREATE\s+(?:GLOBAL\s+|LOCAL\s+)?TEMP(?:ORARY)?\s+TABLE\b`,
      // SELECT ... INTO TEMP makes one too
      String.raw`\bSELECT\b[^'"\x60;]*\bINTO\s+(?:TEMP|TEMPORARY)\s+(?:TABLE\s+)?${NAME}\s+FROM\b`
    ),
    instead: 'a common table expression, or a real table',
  },
  {
    name: 'a cursor that outlives its transaction',
    test: /\bDECLARE\s+\S+[^;'"`]*\bWITH\s+HOLD\b/i,
    instead: 'a cursor without HOLD, or a page of rows',
  },
  {
    name: 'a prepared statement by name',
    test: any(
      statement('PREPARE', String.raw`${NAME}\s*(?:\(|\bAS\b)`),
      statement('EXECUTE', String.raw`${NAME}(?:\s*\(|${END})`),
      statement('DEALLOCATE', String.raw`(?:PREPARE\s+)?(?:ALL|${NAME})`),
      String.raw`\.prepare\(`,
      // The driver prepares a query config that has a name, and keeps it
      // on the session
      String.raw`\.query\(\s*\{[^}]*\bname\s*[,:}]`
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
  return SESSION_STATE_RULES.filter((rule) =>
    typeof rule.test === 'function' ? rule.test(code) : rule.test.test(code)
  ).map((rule) => `${rule.name}: use ${rule.instead}`)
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
    // A named statement, as the driver takes one
    [
      "client.query({ name: 'find-user', text: 'SELECT 1', values: [] })",
      'a prepared statement by name',
    ],
    ["pool.query({ text: 'SELECT 1', name })", 'a prepared statement by name'],
    // A statement that is not the first in its string
    [
      "client.query('SELECT 1; SET statement_timeout = 0')",
      'SET outside a transaction',
    ],
    ['sql`SELECT 1;\n  LISTEN outbox_events`', 'LISTEN or UNLISTEN'],
    ["client.query('BEGIN; COMMIT; RESET ALL')", 'SET outside a transaction'],
    // set_config with anything but a literal true as its third argument
    [
      'sql`SELECT set_config(${name}, ${value}, ${local})`',
      'a setting for the whole session',
    ],
    [
      "sql`SELECT set_config('search_path', 'app', FALSE)`",
      'a setting for the whole session',
    ],
    ['sql`SELECT id INTO TEMP moves FROM transfers`', 'a temporary table'],
    [
      'sql`DECLARE moves CURSOR WITH HOLD FOR SELECT 1`',
      'a cursor that outlives its transaction',
    ],
    [
      'db.execute(sql.raw(`SET ${setting} = ${value}`))',
      'SET outside a transaction',
    ],
    [
      "new Pool({ connectionString, options: '-c statement_timeout=5s' })",
      'a setting for every session',
    ],
    [
      "const url = 'postgres://db/app?options=-c%20search_path%3Dapp'",
      'a setting for every session',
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
    // Words, not SQL
    "label: 'Reset demo'",
    "title: 'Set role'",
    "hint: 'Set it to mock.'",
    "button: 'Reset all'",
    "summary: 'Set role for Riley'",
    "description: 'Select it into temporary storage'",
    "const item = { name: 'Jordan', text: 'Hello' }",
    // The reset of the demo sets its timeouts for its own transaction
    "sql`SELECT set_config('statement_timeout', ${String(budgetMs)}, true), set_config('lock_timeout', '5s', true)`",
    "sql`SELECT set_config('lock_timeout', ${wait}, TRUE)`",
    'sql`SET LOCAL statement_timeout = 0; SELECT 1`',
  ])('lets %s through', (source) => {
    expect(sessionStateIn(source)).toEqual([])
  })
})
