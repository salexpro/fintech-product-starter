import 'server-only'

import { z } from 'zod'

import { ROLE_CHANGE_ERROR_CODES } from '~domain/authz/role-change'
import { roleSetSchema } from '~domain/authz/roles'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'
import {
  approvalPendingProblem,
  roleSchema,
  staleRecordProblem,
  userSchema,
} from './shared'

const userWithRolesSchema = userSchema
  .extend({ roles: z.array(roleSchema) })
  .meta({ id: 'UserWithRoles' })

export const listUsersContract = defineContract({
  operationId: 'listUsers',
  method: 'GET',
  path: '/api/ops/v1/users',
  summary: 'Users and the roles they hold',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:users:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'Up to 200 users, by name.',
      body: z.object({ users: z.array(userWithRolesSchema) }),
    },
  },
})

const rolesAnswerSchema = z.object({
  userId: z.string(),
  roles: z.array(roleSchema),
  approvalId: z.uuid().nullable().meta({
    description: 'The request that waits for a second person, with 202.',
  }),
})

export const assignRolesContract = defineContract({
  operationId: 'assignRoles',
  method: 'POST',
  path: '/api/ops/v1/users/{userId}/roles',
  summary: 'Set the roles a user holds',
  description:
    'Replaces the roles of the user with the ones given. An empty list removes them all. An admin cannot remove their own admin role. While SECOND_APPROVAL_FROM is set, a change that adds a role that can act changes nothing, files a request for a second person and answers 202.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:roles:assign',
  stepUp: 'ops:role:assign',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: z.object({ userId: z.string().min(1).max(128) }),
    body: z.object({
      roles: roleSetSchema,
      expectedRoles: roleSetSchema.optional().meta({
        description:
          'The roles the page showed. A user has no version. If they hold others by now, the request is refused with STALE_RECORD, so a role somebody else took away does not come back.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'The roles the user holds now.',
      body: rolesAnswerSchema,
    },
    202: {
      description:
        'Filed for a second person. The roles are the ones the user still holds.',
      body: rolesAnswerSchema,
    },
  },
  problems: [
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'There is no user with this id.',
    },
    {
      status: 409,
      code: ROLE_CHANGE_ERROR_CODES.own_admin_role,
      description: 'An admin tried to remove their own admin role.',
    },
    staleRecordProblem,
    approvalPendingProblem,
  ],
})
