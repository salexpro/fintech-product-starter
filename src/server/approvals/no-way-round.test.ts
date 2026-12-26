import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Each action that can need a second person has one function that does
// it. This lists who may call each, so a new route cannot release money,
// give a role or let a frozen account go on without going past the
// question whether one person is enough. A caller added here has to ask
// it, or needs a reason not to.

const SRC = fileURLToPath(new URL('../../', import.meta.url))

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({
    file: file.replaceAll('\\', '/'),
    text: readFileSync(`${SRC}/${file}`, 'utf8'),
  }))

const callersOf = (name: string) =>
  files
    .filter(({ text }) => new RegExp(`(?<!function )\\b${name}\\(`).test(text))
    .map(({ file }) => file)
    .sort()

const DECIDE = 'server/approvals/decide.ts'

describe('the functions that act', () => {
  it.each([
    ['decideHold', ['server/compliance/ops.ts']],
    ['executeHoldDecision', [DECIDE, 'server/compliance/ops.ts']],
    ['unparkTransfer', ['server/transfers/ops-resolve.ts']],
    ['executeTransferResolve', [DECIDE, 'server/transfers/ops-resolve.ts']],
    ['executeTravelRuleDecision', [DECIDE, 'server/travel-rule/ops.ts']],
    ['executeLevelChange', [DECIDE, 'server/limits/level.ts']],
    [
      'executeRoleChange',
      ['app/api/ops/v1/users/[userId]/roles/route.ts', DECIDE],
    ],
    // One person freezes, and the demo starts with an account that is frozen.
    // Only an approved request lets one go on
    [
      'freezeAccount',
      ['server/customers/ops-freeze.ts', 'server/demo/world/build.ts'],
    ],
    ['unfreezeAccount', ['server/customers/ops-freeze.ts']],
    ['executeUnfreeze', [DECIDE]],
    ['setCustomerStatus', ['server/customers/freeze.ts']],
  ])('%s has no other caller', (name, callers) => {
    expect(callersOf(name)).toEqual(callers)
  })
})
