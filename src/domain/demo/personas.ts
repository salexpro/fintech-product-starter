import type { Role } from '~domain/authz/roles'

/**
 * The people of the demo. All seven are made up. They exist so that
 * every role can be tried, on a laptop and on the public demo.
 *
 * This file is plain data and holds no secret. Keep it out of client
 * components all the same: scripts/check-build.mjs fails when an
 * address from here reaches the browser's files. Their password and
 * authenticator secrets are in src/server/demo/credentials.ts, which
 * only the server can import. Never seed the personas into a database that holds real
 * accounts.
 */

/** The short name of each persona, in the order of PERSONAS. */
export const PERSONA_KEYS = [
  'jordan',
  'sam',
  'dana',
  'casey',
  'riley',
  'morgan',
  'avery',
] as const
export type PersonaKey = (typeof PERSONA_KEYS)[number]

export interface Persona {
  /** Short name, for `pnpm persona:code <key>` and the demo page. */
  key: PersonaKey
  id: string
  name: string
  email: string
  roles: readonly Role[]
  /** Whether the persona starts with an authenticator app set up. */
  authenticator: boolean
  /**
   * Whether the persona starts verified, as a person or for a business.
   * Only a customer can be: staff have no customer record to verify.
   */
  verified: boolean
  /** Whether the persona signs in for a business, and not as a person. */
  business: boolean
  /** Who they are, in a few words. */
  about: string
}

export const PERSONAS: readonly Persona[] = [
  {
    key: 'jordan',
    id: 'persona_jordan_lee',
    name: 'Jordan Lee',
    email: 'jordan.lee@example.org',
    roles: ['customer'],
    authenticator: true,
    verified: true,
    business: false,
    about:
      'A customer with money to spend: dollars, digital dollars and shares',
  },
  {
    key: 'sam',
    id: 'persona_sam_patel',
    name: 'Sam Patel',
    email: 'sam.patel@example.org',
    roles: ['customer'],
    authenticator: false,
    verified: false,
    business: false,
    about: 'A new customer, before any identity check',
  },
  {
    key: 'dana',
    id: 'persona_dana_ortiz',
    name: 'Dana Ortiz',
    email: 'dana.ortiz@example.org',
    roles: ['customer'],
    authenticator: true,
    verified: true,
    business: true,
    about: 'A customer that is a business, checked and approved',
  },
  {
    key: 'casey',
    id: 'persona_casey_wells',
    name: 'Casey Wells',
    email: 'casey.wells@example.org',
    roles: ['customer'],
    authenticator: true,
    verified: true,
    business: false,
    about:
      'A customer whose account the demo has frozen, after a stranger got in',
  },
  {
    key: 'riley',
    id: 'persona_riley_chen',
    name: 'Riley Chen',
    email: 'riley.chen@example.org',
    roles: ['ops_reviewer'],
    authenticator: true,
    verified: false,
    business: false,
    about: 'Staff who review applications and held payments',
  },
  {
    key: 'morgan',
    id: 'persona_morgan_diaz',
    name: 'Morgan Diaz',
    email: 'morgan.diaz@example.org',
    roles: ['ops_admin'],
    authenticator: true,
    verified: false,
    business: false,
    about:
      'Staff who handle the rest: stuck payments, differences with the bank and big approvals',
  },
  {
    key: 'avery',
    id: 'persona_avery_kim',
    name: 'Avery Kim',
    email: 'avery.kim@example.org',
    roles: ['auditor'],
    authenticator: true,
    verified: false,
    business: false,
    about: 'An auditor, who sees everything and changes nothing',
  },
]

/** The persona with this short name, or undefined for any other value. */
export function personaByKey(key: string): Persona | undefined {
  return PERSONAS.find((persona) => persona.key === key)
}
