import 'server-only'

import { PROVIDER_ERROR_CODES, ProviderError } from './errors'
import type { ProviderKind } from './kinds'

/**
 * Runs a provider call that may take no longer than `ms`.
 *
 * The call gets a signal to hand to its vendor request, and the signal
 * is aborted at the deadline. Should the adapter not listen to it, the
 * wait still ends there: the caller gets a retryable ProviderError with
 * the code PROVIDER_TIMEOUT, and an answer that comes later is let go.
 *
 * Use it for a call made inside a transaction, so a provider that hangs
 * cannot hold the transaction and its locks open. A timeout is retried
 * like an outage. The call may have reached the provider all the same,
 * so the retry has to send the same idempotency key.
 */
export async function withDeadline<T>(
  provider: ProviderKind,
  ms: number,
  call: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new ProviderError({
        code: PROVIDER_ERROR_CODES.timeout,
        retryable: true,
        provider,
        message: `The ${provider} provider did not answer within ${ms} ms`,
      })
      controller.abort(error)
      reject(error)
    }, ms)
  })
  try {
    // A late answer or failure of the call settles nothing: the race is
    // over, and it holds the only handler of the call
    return await Promise.race([call(controller.signal), deadline])
  } finally {
    clearTimeout(timer)
  }
}
