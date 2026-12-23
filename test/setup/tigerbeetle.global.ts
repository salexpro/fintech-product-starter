import { readFileSync } from 'node:fs'
import { GenericContainer, Wait } from 'testcontainers'

/** A TigerBeetle the tests can reach. */
export interface TigerBeetleInfo {
  /** As TIGERBEETLE_ADDRESSES takes them. */
  addresses: string
  clusterId: string
}

declare module 'vitest' {
  export interface ProvidedContext {
    /** Null unless the run asked for one. */
    tigerBeetle: TigerBeetleInfo | null
  }
}

// TigerBeetle keeps this one for tests
const CLUSTER_ID = '0'
const PORT = 3000
const FILE = '/tmp/0_0.tigerbeetle'

/** The image docker-compose.yml names, so that it is pinned in one place. */
const image = () =>
  /image: (ghcr\.io\/tigerbeetle\/\S+)/.exec(
    readFileSync('docker-compose.yml', 'utf8')
  )![1]

/**
 * Starts one TigerBeetle on an empty data file, which goes away with the
 * container.
 *
 * --development does without direct access to the disk and takes less
 * memory. It also answers only 8 clients at a time, and leaves any more
 * waiting with no word. Every test file has a client, so the limit is
 * raised to the 32 a server has without --development.
 */
async function startContainer() {
  const log: string[] = []
  const container = await new GenericContainer(image())
    // Docker's own profile blocks io_uring, which it cannot run without
    .withSecurityOpt('seccomp=unconfined')
    // A container that ends at once is gone before its log is read, so one
    // that fails stays a moment. With -g a stop reaches TigerBeetle too
    .withEntrypoint(['tini', '-g', '--', 'sh', '-c'])
    .withCommand([
      `/tigerbeetle format --development --cluster=${CLUSTER_ID} --replica=0 --replica-count=1 ${FILE} &&
       /tigerbeetle start --development --experimental --limit-pipeline-requests=24 --addresses=0.0.0.0:${PORT} ${FILE} ||
       sleep 5`,
    ])
    .withExposedPorts(PORT)
    .withLogConsumer((stream) =>
      stream.on('data', (line) => log.push(String(line)))
    )
    .withWaitStrategy(Wait.forLogMessage('listening on'))
    .start()
    .catch((error: unknown) => {
      // Its own words say what the machine does not allow
      throw new Error(`TigerBeetle did not start:\n${log.join('')}`, {
        cause: error,
      })
    })
  return {
    // The client takes no host name, and Docker publishes on 127.0.0.1
    info: {
      addresses: `127.0.0.1:${container.getMappedPort(PORT)}`,
      clusterId: CLUSTER_ID,
    },
    stop: async () => {
      await container.stop()
    },
  }
}

/**
 * The TigerBeetle for this run, or none. Asked for with
 * TEST_TIGERBEETLE=on, which starts a container, or with
 * TEST_TIGERBEETLE_ADDRESSES, which uses one that is already running, with
 * cluster id 0.
 */
export async function setUpTigerBeetle(): Promise<{
  info: TigerBeetleInfo | null
  stop(): Promise<void>
}> {
  const addresses = process.env.TEST_TIGERBEETLE_ADDRESSES
  if (addresses) {
    return { info: { addresses, clusterId: CLUSTER_ID }, stop: async () => {} }
  }
  return process.env.TEST_TIGERBEETLE === 'on'
    ? startContainer()
    : { info: null, stop: async () => {} }
}
