import { execFileSync } from 'node:child_process'
import { Client } from 'pg'

import { cronSecret, demo } from './settings'

/**
 * The global setup of the run in demo mode (playwright.demo.config.ts).
 * Playwright starts the app before it runs this, and the app answers
 * /api/version without a database, so the database can be made while
 * it waits.
 *
 * The database is built the way a new demo deployment builds its own:
 * an empty database, the migrations, and one call to the reset route,
 * which marks it as the demo and builds the world. No seed script runs,
 * and nothing here writes a row of the app's data.
 */

const name = decodeURIComponent(new URL(demo.databaseUrl).pathname.slice(1))

// The setup drops the database. Only one whose name says it is for
// these tests may be dropped, so a mistyped URL cannot empty another.
if (!/^[a-z0-9_]+_e2e$/.test(name)) {
  throw new Error(
    `E2E_DEMO_DATABASE_URL names the database "${name}". The end-to-end tests drop their database, so its name has to end in _e2e.`
  )
}

async function withAdmin(work: (client: Client) => Promise<void>) {
  const url = new URL(demo.databaseUrl)
  url.pathname = '/postgres'
  const client = new Client({ connectionString: url.toString() })
  await client.connect()
  try {
    await work(client)
  } finally {
    await client.end()
  }
}

/** The answer of the reset route, as far as the setup reads it. */
interface ResetAnswer {
  status: string
  epoch: number
}

export default async function demoGlobalSetup() {
  await withAdmin(async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    await admin.query(`CREATE DATABASE "${name}"`)
  })
  try {
    execFileSync('pnpm', ['--silent', 'db:migrate'], {
      env: { ...process.env, ...demo.appEnv, NODE_ENV: 'development' },
      stdio: 'pipe',
    })
  } catch (error) {
    const { stderr = '' } = error as { stderr?: Buffer }
    throw new Error(`pnpm db:migrate failed:\n${stderr}`, { cause: error })
  }

  const response = await fetch(`${demo.baseURL}/api/cron/demo-reset`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cronSecret}` },
  })
  const text = await response.text()
  if (response.status !== 200) {
    throw new Error(
      `The first build through the reset route answered ${response.status}: ${text}`
    )
  }
  const answer = JSON.parse(text) as ResetAnswer
  if (answer.status !== 'built' || answer.epoch !== 1) {
    throw new Error(`The first build did not build world 1: ${text}`)
  }
}
