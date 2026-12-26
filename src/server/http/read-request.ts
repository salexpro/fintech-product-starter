import 'server-only'

import type { z } from 'zod'

import { API_ERROR_CODES, type FieldProblem } from '~lib/api/problem'

import type { RouteContract } from './contract'
import { ApiProblem } from './problem'

/** The parts of a request that a contract says something about. */
type Part = 'params' | 'query' | 'body'

const fieldProblems = (error: z.ZodError, prefix: string): FieldProblem[] =>
  error.issues.map((issue) => ({
    path: [prefix, ...issue.path].filter((part) => part !== '').join('.'),
    message: issue.message,
  }))

/**
 * Reads what a request says with the contract of its route. What the
 * contract does not list is dropped, and a field that is missing or wrong
 * is a 422 that names it.
 *
 * Two callers read requests, and both do it here, so they cannot read one
 * differently: defineRoute, when a request arrives, and stepUpTarget, when
 * somebody asks for a code for one that will.
 *
 * `at` says where each part sits in what the caller sent, for the errors.
 */
export function readWithContract(
  { request }: Pick<RouteContract, 'request'>,
  given: Partial<Record<Part, unknown>>,
  at: Partial<Record<Part, string>> = {}
): Record<Part, unknown> {
  const errors: FieldProblem[] = []
  const read = (part: Part) => {
    const schema: z.ZodType | undefined = request[part]
    if (!schema) return undefined
    const result = schema.safeParse(given[part])
    if (result.success) return result.data
    errors.push(...fieldProblems(result.error, at[part] ?? ''))
    return undefined
  }
  const parts = {
    params: read('params'),
    query: read('query'),
    body: read('body'),
  }
  if (errors.length > 0) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors,
    })
  }
  return parts
}
