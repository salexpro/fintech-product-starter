import type { StepUpScope } from '~domain/step-up/policy'
import { withStepUp, type StepUpDeps } from '~lib/auth/with-step-up'

import {
  sendWithIdempotencyKey,
  type IdempotencyHeaders,
  type IdempotencyKeys,
} from './idempotency'

export interface WriteOptions<Request, Result> extends StepUpDeps {
  /** The keys of the form or button this write belongs to. */
  keys: IdempotencyKeys<Request>
  /** What is being sent. The same content gets the same key. */
  request: Request
  /** The step-up scope of the route, when it has one. */
  scope?: StepUpScope | null
  /** Makes the call, with the headers it is given. */
  send: (headers: IdempotencyHeaders) => Promise<Result>
}

/**
 * Sends a write the safe way, with the two guards composed in the one
 * order that works:
 *
 * - The idempotency key is picked first, once, from the content.
 * - Inside that, step-up may send the request a second time after the
 *   person verifies. Both sends carry the same key, so the server sees
 *   one request and runs it once.
 *
 * The key is released when the write succeeds, and kept when it fails
 * or is cancelled, so pressing the button again repeats the same
 * request instead of starting a new one.
 */
export function sendWrite<Request, Result>({
  keys,
  request,
  scope,
  send,
  ...deps
}: WriteOptions<Request, Result>): Promise<Result> {
  return sendWithIdempotencyKey(keys, request, (headers) =>
    scope ? withStepUp(() => send(headers), { scope, ...deps }) : send(headers)
  )
}
