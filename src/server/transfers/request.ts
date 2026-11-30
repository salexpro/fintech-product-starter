import 'server-only'

import { getAsset, type AssetCode } from '~domain/money/assets'
import { MoneyError, parseDecimal } from '~domain/money/decimal'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { API_ERROR_CODES } from '~lib/api/problem'
import { ApiProblem } from '~server/http/problem'

/**
 * Reads the amount of a request as minor units of its asset. The API
 * takes a decimal string, never a number (ADR 0003). A value with more
 * decimals than the asset has is refused, not rounded, and the answer
 * names the field so a form can show it there.
 */
export function readAmount(
  text: string,
  asset: AssetCode,
  path = 'amount'
): bigint {
  try {
    return parseDecimal(text, getAsset(asset).scale)
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [{ path, message: error.message }],
    })
  }
}

/**
 * The idempotency key a request was sent with. defineRoute has checked
 * it by the time a handler runs. The transfer keeps it as well, under
 * a unique index of its own (ADR 0005, layer three).
 */
export function idempotencyKeyOf(request: Request): string | null {
  return request.headers.get(IDEMPOTENCY_KEY_HEADER)
}
