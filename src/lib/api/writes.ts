import type { Middleware } from 'openapi-fetch'

import { pagesAreOld, writeWasLost } from '~lib/after-write'

import { NoAnswerError } from './errors'
import { isOfflineError } from './offline'
import type { paths } from './schema.gen'

/**
 * Reads that are sent as a POST, since what they look for must not be in an
 * address (docs/security.md).
 */
const READS_BY_POST = new Set<string>(['/api/ops/v1/customers/search'])

/** The writes behind the forms that move money, and the lists they add to. */
const MONEY = new Set<string>([
  '/api/v1/deposits',
  '/api/v1/withdrawals',
  '/api/v1/conversions',
  '/api/v1/orders',
  '/api/v1/orders/{orderId}/cancel',
  '/api/v1/destinations',
  '/api/v1/destinations/{destinationId}',
] satisfies (keyof paths)[])

const isWrite = ({ method }: Request, path: string) =>
  method !== 'GET' && method !== 'HEAD' && !READS_BY_POST.has(path)

/** Whether a request moves money, so that a lost answer to it matters. */
export const movesMoney = (request: Request, path: string) =>
  isWrite(request, path) && MONEY.has(path)

/**
 * Says that something was written, for every write this client sends
 * (after-write.ts). As it goes out, since the server may act before it
 * answers, and once more with the answer, since a page can be read in between.
 *
 * An answer that never came, and one that says the server broke, leave it
 * open whether the write happened.
 */
export const writesMiddleware: Middleware = {
  onRequest({ request, schemaPath }) {
    if (isWrite(request, schemaPath)) pagesAreOld()
    return undefined
  },
  onResponse({ request, response, schemaPath }) {
    if (!isWrite(request, schemaPath)) return undefined
    if (response.status >= 500) writeWasLost()
    else pagesAreOld()
    return undefined
  },
  onError({ request, schemaPath, error }) {
    if (!isWrite(request, schemaPath)) return undefined
    writeWasLost()
    return movesMoney(request, schemaPath) && !isOfflineError(error)
      ? new NoAnswerError()
      : undefined
  },
}
