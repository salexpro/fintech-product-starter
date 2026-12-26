// Prints the newest mail the mock was given, so you can open the link to a
// new password on your own machine. With an address, the newest to that one.
//
//   pnpm mail:last [address]
//
// A link in it signs somebody in, so it refuses to run in production.
import '../load-env'

import { closeDb } from '~server/db/client'
import { serverEnv } from '~server/env'
import { mailSandbox } from '~server/providers/email'

async function main() {
  if (serverEnv().NODE_ENV === 'production') {
    throw new Error('mail:last is a development tool')
  }
  const sandbox = mailSandbox()
  if (!sandbox) throw new Error('EMAIL_PROVIDER is not the mock')
  const address = process.argv[2]
  const mail = address
    ? await sandbox.latestTo(address)
    : ((await sandbox.all())[0] ?? null)
  console.log(
    mail
      ? `To: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}`
      : 'There is no mail yet'
  )
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => closeDb())
