// Loaded with `node --import` into a script that a test runs in a
// process of its own. It writes the text of every statement the script
// sends to Postgres, one JSON string a line, to the file named by
// CAPTURE_STATEMENTS_TO, as the tests that run code in their own
// process watch `Client.prototype.query`. Without the setting it does
// nothing.
import { appendFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const target = process.env.CAPTURE_STATEMENTS_TO

if (target) {
  // The repo's own pg, the one the script's database client loads
  const { Client } = createRequire(import.meta.url)('pg')
  const query = Client.prototype.query
  Client.prototype.query = function (...args) {
    const [first] = args
    const text = typeof first === 'string' ? first : String(first?.text ?? '')
    appendFileSync(target, `${JSON.stringify(text)}\n`)
    return query.apply(this, args)
  }
}
