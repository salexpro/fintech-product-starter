import 'server-only'

import { DrizzleQueryError } from 'drizzle-orm'

/** The longest description. The `last_error` of an outbox event holds one. */
export const MAX_ERROR_LENGTH = 500
const MAX_STATEMENT_LENGTH = 120
/** A guard against a chain of causes built without end. */
const MAX_CAUSES = 1_000

/** A Postgres error code, such as 22012 for a division by zero. */
const SQLSTATE = /^[0-9A-Z]{5}$/
/** A Node system error code, such as ECONNREFUSED or EAI_AGAIN. */
const SYSTEM_CODE = /^E[A-Z0-9_]+$/

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 3)}...` : text

/**
 * The message of one error in a chain, with nothing of the data in it.
 * A query error keeps its statement, short, and never its parameters.
 * Postgres repeats a value it could not read at the end of its message,
 * as in `invalid input syntax for type uuid: "..."`, so that part goes.
 */
function messageOf(error: Error, sqlState: string | undefined): string {
  if (error instanceof DrizzleQueryError) {
    const statement = error.query.replace(/\s+/g, ' ').trim()
    return `Failed query: ${shorten(statement, MAX_STATEMENT_LENGTH)}`
  }
  // Whatever copied a query error's message carries its parameters too
  const cut = error.message.indexOf('\nparams:')
  let message = (cut === -1 ? error.message : error.message.slice(0, cut))
    .replace(/\s+/g, ' ')
    .trim()
  if (sqlState !== undefined) {
    message = message
      .replace(/: ".*"$/, '')
      .replace(/^value ".*" is out of range/, 'value is out of range')
  }
  return message
}

/**
 * Text for a value that is not an Error. String() throws for an object
 * with no prototype or a toString that throws, and a description that
 * throws would replace the handler's own failure with its own.
 */
function textOf(value: unknown): string {
  try {
    return String(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

function describeOne(error: unknown): string {
  if (!(error instanceof Error)) return textOf(error)
  const raw = (error as { code?: unknown }).code
  const code =
    typeof raw === 'string' && (SQLSTATE.test(raw) || SYSTEM_CODE.test(raw))
      ? raw
      : undefined
  const sqlState = code !== undefined && SQLSTATE.test(code) ? code : undefined
  const message = messageOf(error, sqlState)
  return `${error.name}: ${message}${code ? ` [${code}]` : ''}`
}

/**
 * The error that says what happened. An AggregateError with no message
 * of its own, as Node throws when no address of a host answers, says
 * it through the first of the errors it holds.
 */
function speaking(error: unknown): unknown {
  if (
    error instanceof AggregateError &&
    error.message === '' &&
    error.errors.length > 0
  ) {
    return error.errors[0]
  }
  return error
}

/**
 * What a failed attempt records in `last_error` and logs: the cause
 * first, then what it came through. A query that failed reads
 * `error: division by zero [22012]; via Error: Failed query: select 1/0`.
 *
 * It follows `error.cause` down to the error that started it, because a
 * query error's own message says only which statement failed. Each
 * error keeps its code, a Postgres one such as 22012 or a Node one such
 * as ECONNREFUSED, and an AggregateError with no message of its own is
 * read through the first error it holds. It never
 * holds the parameters of a query: they can be anything a flow stored,
 * and the column is read by people and kept with the event. It walks
 * the whole chain and stays within MAX_ERROR_LENGTH: the root comes
 * first, then the wrappers nearest to it, so what is cut when it is too
 * long is the outermost.
 */
export function describeError(error: unknown): string {
  try {
    return describeChain(error)
  } catch {
    // Something in the error itself threw, such as a getter. The
    // failure is still recorded, if not described.
    return 'An error that could not be described'
  }
}

function describeChain(error: unknown): string {
  const chain: unknown[] = []
  for (
    let current: unknown = error;
    current !== undefined && current !== null && chain.length < MAX_CAUSES;
    current = current instanceof Error ? current.cause : undefined
  ) {
    current = speaking(current)
    if (chain.includes(current)) break
    chain.push(current)
  }
  // Root first, then outwards, until there is no room left
  const parts: string[] = []
  let length = 0
  for (const link of chain.reverse()) {
    if (length > MAX_ERROR_LENGTH) break
    const part =
      parts.length === 0 ? describeOne(link) : `via ${describeOne(link)}`
    parts.push(part)
    length += part.length + 2
  }
  const text = parts.join('; ')
  // A text column cannot hold a NUL or half a surrogate pair either
  return shorten(
    text.toWellFormed().replaceAll('\u0000', '\uFFFD'),
    MAX_ERROR_LENGTH
  )
}

/**
 * Where an error was thrown, for a log line: the frames of its stack,
 * without the message the stack starts with. That message is the raw
 * one, which for a failed query holds its parameters. Log it next to
 * describeError(error).
 */
export function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== 'string') {
    return undefined
  }
  const frames = error.stack.split('\n').filter((line) => /^\s+at /.test(line))
  return frames.length > 0 ? frames.join('\n') : undefined
}
