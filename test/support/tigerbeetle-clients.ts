import type { Client } from 'tigerbeetle-node'

import { tigerBeetleInfo } from '~test/setup/test-tigerbeetle'

/** TigerBeetle's own client, on the run's TigerBeetle or a proxy to it. */
export async function openClient(
  addresses = tigerBeetleInfo!.addresses
): Promise<Client> {
  const { createClient } = await import('tigerbeetle-node')
  return createClient({
    cluster_id: BigInt(tigerBeetleInfo!.clusterId),
    replica_addresses: addresses,
  })
}

/** Sessions a cluster keeps. One more ends the one that was quiet longest. */
const SESSIONS = 64

/**
 * Ends every session that is quiet meanwhile, by filling the table with new
 * ones. It takes about 6 seconds. They come in groups, because the server
 * answers fewer clients at a time than it keeps sessions: 32, for the three
 * test files that may do this at once and the clients of the others.
 */
export async function evictOthers() {
  const together = 8
  for (let opened = 0; opened < SESSIONS; opened += together) {
    const clients = await Promise.all(
      Array.from({ length: together }, () => openClient())
    )
    await Promise.all(clients.map((client) => client.lookupAccounts([1n])))
    for (const client of clients) client.destroy()
  }
}
