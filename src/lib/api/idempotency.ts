import { canonicalJson } from '~domain/idempotency/hash'
import { SPENT_KEY_CODES } from '~domain/idempotency/outcome'

/** The request header the API reads the key from. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key'

/** The headers of a keyed request, as the typed client wants them. */
export type IdempotencyHeaders = { [IDEMPOTENCY_KEY_HEADER]: string }

const spentCodes: ReadonlySet<string> = new Set(SPENT_KEY_CODES)

export interface IdempotencyKeys<Request> {
  /**
   * The key to send with this request. The same content always gets the
   * same key, so a resubmit after a failed request is recognised by the
   * API as the same request.
   */
  keyFor(request: Request): string
  /**
   * Forget this key of this content: the same content entered again gets
   * a new key. Does nothing when the content has a newer key by now, so
   * a late answer to an older request never takes away the key of a
   * request that is still on its way.
   */
  release(request: Request, key: string): void
}

export interface IdempotencyKeysOptions<Request> {
  /**
   * What makes two submits "the same request". Defaults to every field,
   * as canonical JSON, so it does not depend on how the caller built the
   * object.
   */
  contentOf?: (request: Request) => string
  /** Makes a new key. Defaults to a random UUID, which the API accepts. */
  generateKey?: () => string
}

/**
 * Idempotency keys for one open form.
 *
 * If a write reaches the server but its response is lost, the person
 * sees an error and may press the button again. Sent under the same key,
 * that second request gets the first result back instead of moving money
 * twice. The same holds when a request is answered with "verify first"
 * and sent again after step-up: it is the same request, so it keeps its
 * key.
 *
 * - The same content gets the same key, also after the person edits the
 *   form and restores it.
 * - Different content gets a different key: an edited request is a new
 *   request, never a conflict.
 * - A key is made only when it is first needed (on submit), so rendering
 *   creates nothing.
 * - The keys live as long as the form stays open. Reloading the page, or
 *   leaving the form and coming back, starts with new keys.
 */
export function createIdempotencyKeys<Request>({
  contentOf = canonicalJson,
  generateKey = () => crypto.randomUUID(),
}: IdempotencyKeysOptions<Request> = {}): IdempotencyKeys<Request> {
  const keysByContent = new Map<string, string>()

  return {
    keyFor(request) {
      const content = contentOf(request)
      const known = keysByContent.get(content)
      if (known) return known
      const key = generateKey()
      keysByContent.set(content, key)
      return key
    },
    release(request, key) {
      const content = contentOf(request)
      if (keysByContent.get(content) === key) keysByContent.delete(content)
    },
  }
}

/**
 * True when the API answered that the key sent with a request cannot be
 * used any more: it belongs to a different request, or to a resource
 * that has since failed or been cancelled. Reads `status` and `code`
 * from the error without importing an error class.
 */
export function isSpentIdempotencyKeyError(error: unknown): boolean {
  const { status, code } = (error ?? {}) as {
    status?: unknown
    code?: unknown
  }
  return status === 409 && typeof code === 'string' && spentCodes.has(code)
}

/**
 * Sends one request under the key of its content, and settles the key by
 * the outcome:
 *
 * - it succeeded: the key is released, so the same content entered again
 *   is a new request;
 * - the API says the key is spent: released as well, so the next submit
 *   can go through;
 * - any other failure (no answer, a 5xx, a validation error, a step-up
 *   challenge, "still in progress"): the key is kept. The request may
 *   have reached the server, and the next submit of the same content
 *   must be the same request.
 *
 * So the key is held for one attempt until it has a final answer. It
 * does not stop a double click: a second send that starts after the
 * first succeeded finds the key released and is a new request. The
 * form's submit guard (useSubmitGuard) is what sends once.
 */
export async function sendWithIdempotencyKey<Request, Response>(
  keys: IdempotencyKeys<Request>,
  request: Request,
  send: (headers: IdempotencyHeaders) => Promise<Response>
): Promise<Response> {
  const key = keys.keyFor(request)
  try {
    const result = await send({ [IDEMPOTENCY_KEY_HEADER]: key })
    keys.release(request, key)
    return result
  } catch (error) {
    if (isSpentIdempotencyKeyError(error)) keys.release(request, key)
    throw error
  }
}
