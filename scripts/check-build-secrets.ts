// Prints, as JSON, what must never reach the browser: the demo personas'
// password, their authenticator secrets and their email addresses.
// scripts/check-build.mjs runs it and looks for each value in what the
// build sends to browsers. It never prints the values itself.
//
// The credentials module is server only, so this runs with the
// react-server condition, through tsx:
//
//   node --conditions=react-server --import tsx scripts/check-build-secrets.ts
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { PERSONAS } from '~domain/demo/personas'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'

export interface Secret {
  /** What it is, for the report. Never the value. */
  label: string
  value: string
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/**
 * RFC 4648 base32, without padding: how an authenticator secret is
 * shown in an otpauth:// address or typed into an app.
 */
export function base32(text: string): string {
  let bits = ''
  for (const byte of new TextEncoder().encode(text)) {
    bits += byte.toString(2).padStart(8, '0')
  }
  let out = ''
  for (let i = 0; i < bits.length; i += 5) {
    out += BASE32[Number.parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]
  }
  return out
}

/**
 * The start every authenticator secret shares. The secrets are made
 * from a fixed recipe and the persona's key, so the recipe alone in the
 * browser gives every one of them away.
 */
export function secretRecipePrefix(): string {
  const secrets = PERSONAS.map((persona) => personaTotpSecret(persona))
  let prefix = secrets[0]
  for (const secret of secrets) {
    while (!secret.startsWith(prefix)) prefix = prefix.slice(0, -1)
  }
  return prefix
}

export function demoSecrets(): Secret[] {
  const prefix = secretRecipePrefix()
  // Only whole base32 characters: the last one also holds bits of what
  // follows the prefix
  const prefixInBase32 = base32(prefix).slice(
    0,
    Math.floor((prefix.length * 8) / 5)
  )
  return [
    { label: 'the password of the demo personas', value: PERSONA_PASSWORD },
    {
      label: 'the start every authenticator secret shares',
      value: prefix,
    },
    {
      label: 'the start every authenticator secret shares, in base32',
      value: prefixInBase32,
    },
    ...PERSONAS.flatMap((persona) => {
      const secret = personaTotpSecret(persona)
      return [
        {
          label: `the authenticator secret of ${persona.name}`,
          value: secret,
        },
        {
          label: `the authenticator secret of ${persona.name}, in base32`,
          value: base32(secret),
        },
        {
          label: `the email address of ${persona.name}`,
          value: persona.email,
        },
      ]
    }),
  ]
}

const runDirectly =
  process.argv[1] !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])

if (runDirectly) {
  process.stdout.write(JSON.stringify(demoSecrets()))
}
