// Prints the code a demo persona's authenticator app shows right now,
// so you can sign in and pass step-up without a phone.
//
//   pnpm persona:code jordan
//
// It works because the personas' secrets are public (see
// src/server/demo/credentials.ts), which is also why it refuses to run
// in production.
import '../load-env'

import { PERSONAS } from '~domain/demo/personas'
import {
  TOTP_PERIOD_SECONDS,
  totpCode,
  totpStep,
} from '~server/auth/better-auth/totp'
import { personaTotpSecret } from '~server/demo/credentials'
import { serverEnv } from '~server/env'

async function main() {
  if (serverEnv().NODE_ENV === 'production') {
    throw new Error('persona:code is a development tool')
  }
  const key = process.argv[2]?.toLowerCase()
  const persona = PERSONAS.find(
    (candidate) => candidate.key === key && candidate.authenticator
  )
  if (!persona) {
    const known = PERSONAS.filter((candidate) => candidate.authenticator)
      .map((candidate) => candidate.key)
      .join(', ')
    throw new Error(`Usage: pnpm persona:code <${known.replace(/, /g, '|')}>`)
  }

  const now = new Date()
  const code = await totpCode(personaTotpSecret(persona), totpStep(now))
  const left =
    TOTP_PERIOD_SECONDS -
    (Math.floor(now.getTime() / 1000) % TOTP_PERIOD_SECONDS)
  console.log(`${code}   ${persona.name}, valid for ${left} more seconds`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
