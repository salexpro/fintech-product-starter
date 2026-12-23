import { describe } from 'vitest'

import { describeLedgerStore } from '~test/contracts/ledger-store'
import {
  createTigerBeetleDb,
  tigerBeetleInfo,
  setTigerBeetleStore,
} from '~test/setup/test-tigerbeetle'

setTigerBeetleStore()

describe.skipIf(!tigerBeetleInfo)('with a TigerBeetle', () => {
  describeLedgerStore('TigerBeetle', { createDb: createTigerBeetleDb })
})
