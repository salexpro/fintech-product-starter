import 'server-only'

import { z } from 'zod'

import { PERMISSIONS } from '~domain/authz/permissions'
import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import { ROLES } from '~domain/authz/roles'
import { STEP_UP_METHODS, STEP_UP_SCOPES } from '~domain/step-up/policy'
import { PROBLEM_CODES } from '~lib/api/problem'

import type { RouteProblem } from '../contract'

// Schemas that several contracts share. One with an `id` becomes a
// named component in the OpenAPI document, and a named type in the
// generated client.

export const roleSchema = z.enum(ROLES).meta({
  id: 'Role',
  description: 'A role a user can hold.',
})

export const permissionSchema = z.enum(PERMISSIONS).meta({
  id: 'Permission',
  description: 'Something a role allows, as area:thing:verb.',
})

export const stepUpScopeSchema = z.enum(STEP_UP_SCOPES).meta({
  id: 'StepUpScope',
  description: 'What a step-up verification is for.',
})

export const stepUpMethodSchema = z.enum(STEP_UP_METHODS).meta({
  id: 'StepUpMethod',
  description: 'How a second factor can be proven.',
})

export const userSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    twoFactorEnabled: z
      .boolean()
      .meta({ description: 'Whether the user has a second factor set up.' }),
  })
  .meta({ id: 'User' })

/** Every error the API answers with. See src/lib/api/problem.ts. */
export const problemSchema = z
  .object({
    type: z.string().meta({ description: 'Always about:blank.' }),
    title: z.string().meta({ description: 'The HTTP status in words.' }),
    status: z.int(),
    code: z.enum(PROBLEM_CODES).meta({
      description: 'Stable and machine readable. Branch on this.',
    }),
    detail: z
      .string()
      .optional()
      .meta({ description: 'What went wrong, for a person to read.' }),
    requestId: z.string().optional(),
    errors: z
      .array(
        z.object({
          path: z.string().meta({
            description: 'Dotted path into the request, such as roles.0.',
          }),
          message: z.string(),
        })
      )
      .optional()
      .meta({ description: 'Field errors, with VALIDATION_FAILED.' }),
    scope: stepUpScopeSchema.optional().meta({
      description: 'The scope to verify for, with STEP_UP_REQUIRED.',
    }),
    retryAfterSeconds: z.int().optional(),
  })
  .meta({
    id: 'Problem',
    description: 'A problem document (RFC 9457) with a stable code.',
  })

/**
 * For the `problems` of a contract whose route calls requireCustomer:
 * what a signed-in user without a customer record is answered.
 */
export const customerRequiredProblem: RouteProblem = {
  status: 403,
  code: CUSTOMER_ERROR_CODES.required,
  description:
    'The signed-in user has no customer record, as with a member of staff.',
}
