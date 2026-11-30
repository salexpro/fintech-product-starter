import 'server-only'

import {
  CONVERSION_ERROR_CODES,
  type ConversionErrorCode,
} from '~domain/conversions/conversion'
import { ApiProblem } from '~server/http/problem'

/**
 * A conversion the rules refuse. A plain error, so code that is not a
 * route can request a conversion and read the refusal.
 */
export class ConversionRefusedError extends Error {
  override name = 'ConversionRefusedError'

  constructor(
    readonly code: ConversionErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
  }
}

export const CONVERSION_REFUSAL_COPY = {
  mint: 'You do not have enough dollars available for this conversion.',
  burn: 'You do not have enough ACUSD available for this conversion.',
} as const

/** Runs `work`, and answers a refusal as a problem document. */
export async function withConversionProblems<T>(
  work: () => Promise<T>
): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ConversionRefusedError) {
      throw new ApiProblem({
        status: 409,
        code: error.code,
        detail: error.message,
      })
    }
    throw error
  }
}

export { CONVERSION_ERROR_CODES }
