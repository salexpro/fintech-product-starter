import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'

const quiet = new AsyncLocalStorage<true>()

/**
 * Runs a read that starts no background work, though its route would (kick).
 *
 * For a page that asks the API while it is drawn. It may be drawn for somebody
 * who only stopped at a link, and that must not move payments or send
 * webhooks. Once the page is open it asks by itself while something is on its
 * way, and that keeps it moving.
 */
export const withoutKicks = <T>(read: () => Promise<T>): Promise<T> =>
  quiet.run(true, read)

export const isQuiet = () => quiet.getStore() === true
