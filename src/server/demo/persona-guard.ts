import 'server-only'

import { and, eq } from 'drizzle-orm'

import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import {
  DEMO_PERSON_FIXED_COPY,
  FREEZABLE_PERSONA_ID,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
import type { Executor } from '~server/db/client'
import { customers, userRoles, withdrawalDestinations } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'

import { PERSONA_ADDRESSES } from '~server/db/seed'

import { STRANGER_WALLET, WORLD_CUSTOMERS } from './world/cast'

/**
 * What makes a demo person cannot be changed through the API in demo
 * mode: their roles, their identity checks, the sessions of the other
 * visitors signed in as them, and the addresses the demo world gave
 * them. defineRoute asks
 * this for every write, in demo mode only, after the request has
 * passed its contract. Their sign-in is guarded in Better Auth's
 * endpoints (src/server/auth/better-auth/served-endpoints.ts).
 */

const refuse = (detail: string) =>
  new ApiProblem({
    status: 403,
    code: DEMO_LIMIT_CODES.person_fixed,
    detail,
  })

/**
 * Whether a customer is one whom every visitor shares: a persona, or a
 * made-up customer of the world, who leaves something for staff to work on.
 * Freezing one would take that away from everybody else until the reset, so
 * the gate of a customer refuses it in the demo (src/server/customers). The
 * one who is there to be frozen and let go on is left out.
 */
export const isSharedByVisitors = (userId: string): boolean =>
  userId !== FREEZABLE_PERSONA_ID &&
  (isDemoPersonaId(userId) ||
    WORLD_CUSTOMERS.some((customer) => customer.id === userId))

/** The addresses the seed gives a persona, and the one a stranger left. */
const WORLD_ADDRESSES = [...PERSONA_ADDRESSES, STRANGER_WALLET]

/**
 * Whether an address of a persona is one the demo world gives them:
 * one of WORLD_ADDRESSES, by its name and its address. A visitor
 * cannot add one like it in the demo, where a name is a choice from a
 * list that holds none of theirs.
 */
async function cameWithTheWorld(
  db: Executor,
  userId: string,
  destinationId: string
): Promise<boolean> {
  const [destination] = await db
    .select({
      label: withdrawalDestinations.label,
      address: withdrawalDestinations.address,
    })
    .from(withdrawalDestinations)
    .innerJoin(customers, eq(customers.id, withdrawalDestinations.customerId))
    .where(
      and(
        eq(withdrawalDestinations.id, destinationId),
        eq(customers.userId, userId)
      )
    )
  return (
    destination !== undefined &&
    WORLD_ADDRESSES.some(
      (world) =>
        world.label === destination.label &&
        world.address.toLowerCase() === destination.address.toLowerCase()
    )
  )
}

/**
 * A role change the demo refuses, or null. The people the demo makes
 * are shared by every visitor: a persona's roles, and those of the
 * world's made-up customers, stay as they are. Nobody loses the
 * customer role, which would take a customer's records out of reach
 * for the next visitor. Giving a staff role to a visitor who started
 * as a new customer stays allowed: it shows roles working.
 */
async function rolesRefusal(
  db: Executor,
  userId: string | undefined,
  body: unknown
): Promise<ApiProblem | null> {
  if (!userId) return null
  if (isDemoPersonaId(userId)) return refuse(DEMO_PERSON_FIXED_COPY.roles)
  if (WORLD_CUSTOMERS.some((customer) => customer.id === userId)) {
    return refuse(DEMO_PERSON_FIXED_COPY.worldRoles)
  }
  const roles = (body as { roles?: readonly string[] } | undefined)?.roles
  if (!roles || roles.includes('customer')) return null
  const [held] = await db
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(and(eq(userRoles.userId, userId), eq(userRoles.role, 'customer')))
  return held ? refuse(DEMO_PERSON_FIXED_COPY.customerRole) : null
}

/**
 * The refusal for a write that would change a demo person, or null.
 * Handles every operation in DEMO_PERSON_GUARDED (limits.ts).
 */
export async function demoPersonRefusal(input: {
  operationId: string
  params: unknown
  body?: unknown
  session: { user: { id: string } } | null
  db: Executor
}): Promise<ApiProblem | null> {
  const caller = input.session?.user.id
  const params = (input.params ?? {}) as Record<string, string | undefined>
  switch (input.operationId) {
    case 'assignRoles':
      return rolesRefusal(input.db, params.userId, input.body)
    case 'revokeOtherSessions':
      return caller && isDemoPersonaId(caller)
        ? refuse(DEMO_PERSON_FIXED_COPY.sessions)
        : null
    case 'saveOnboardingDraft':
    case 'submitOnboarding':
    case 'chooseSandboxOutcome':
    case 'saveBusinessDraft':
    case 'submitBusiness':
      return caller && isDemoPersonaId(caller)
        ? refuse(DEMO_PERSON_FIXED_COPY.onboarding)
        : null
    case 'startPasskeyEnrolment':
    case 'addPasskey':
    case 'renamePasskey':
    case 'removePasskey':
      return caller && isDemoPersonaId(caller)
        ? refuse(DEMO_PERSON_FIXED_COPY.passkeys)
        : null
    case 'renewBackupCodes':
    case 'startOtherAuthenticator':
    case 'confirmAuthenticator':
      return caller && isDemoPersonaId(caller)
        ? refuse(DEMO_PERSON_FIXED_COPY.signIn)
        : null
    case 'removeDestination':
      return caller &&
        isDemoPersonaId(caller) &&
        params.destinationId &&
        (await cameWithTheWorld(input.db, caller, params.destinationId))
        ? refuse(DEMO_PERSON_FIXED_COPY.address)
        : null
    default:
      return null
  }
}
