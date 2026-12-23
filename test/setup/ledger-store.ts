import { inject } from 'vitest'

// With LEDGER_STORE=tigerbeetle the whole run has its ledger there. The
// address is only known once the container is up (tigerbeetle.global.ts),
// so it is put with the setting here, before a test file reads either
const tigerBeetle = inject('tigerBeetle')
if (process.env.LEDGER_STORE === 'tigerbeetle' && tigerBeetle) {
  process.env.TIGERBEETLE_ADDRESSES = tigerBeetle.addresses
  process.env.TIGERBEETLE_CLUSTER_ID = tigerBeetle.clusterId
}
