import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(repo, 'scripts/dev/persona-fund.ts')
const TSX = join(repo, 'node_modules/tsx/dist/cli.mjs')

// A folder with no .env files, so nothing gives the script a database
let cwd: string
beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), 'persona-fund-'))
})
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

/** Runs the script as `pnpm persona:fund` does, with no DATABASE_URL. */
function fund(args: string[], nodeEnv: 'production' | 'development') {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: nodeEnv }
  delete env.DATABASE_URL
  const result = spawnSync(
    process.execPath,
    [
      TSX,
      '--tsconfig',
      join(repo, 'tsconfig.json'),
      '--conditions=react-server',
      SCRIPT,
      ...args,
    ],
    { cwd, env, encoding: 'utf8', timeout: 60_000 }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

describe('pnpm persona:fund', () => {
  it.each([[['jordan', '10']], [['jordan', '50', 'ACUSD']], [[]]])(
    'refuses in production before it looks for a database, given %j',
    (args) => {
      const { status, output } = fund(args, 'production')
      expect(status).toBe(1)
      expect(output).toMatch(
        /is a development tool.*does not run in production/
      )
      expect(output).not.toMatch(/DATABASE_URL|EnvError/)
    },
    60_000
  )
})
