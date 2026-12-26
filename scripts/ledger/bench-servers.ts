import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { GenericContainer, Wait } from 'testcontainers'

/**
 * The two servers `pnpm ledger:bench` measures: containers of its own, or
 * the ones somebody names for it.
 *
 * It takes them from BENCH_ settings alone. Those of the app are never read
 * here, so a shell that has them set does not point the benchmark at them.
 */
export interface GivenServers {
  /** Undefined to start one. */
  databaseUrl?: string
  tigerBeetleAddresses?: string
}

export const givenServers = (env: NodeJS.ProcessEnv): GivenServers => ({
  databaseUrl: env.BENCH_DATABASE_URL || undefined,
  tigerBeetleAddresses: env.BENCH_TIGERBEETLE_ADDRESSES || undefined,
})

/**
 * The cluster TigerBeetle keeps for tests. One with another id does not
 * answer, so a ledger in production is safe from the benchmark. The one in
 * docker-compose.yml has this id too, so do not name it.
 */
export const CLUSTER_ID = '0'

const TIGERBEETLE_PORT = 3000
const FILE = '/bench/0_0.tigerbeetle'

/**
 * How TigerBeetle is started: with its defaults. Never with --development,
 * whose help says not to use it for benchmarks. It makes the requests and the
 * caches small, and takes a disk it cannot write to past the system's cache.
 */
export const TIGERBEETLE = {
  format: `/tigerbeetle format --cluster=${CLUSTER_ID} --replica=0 --replica-count=1 ${FILE}`,
  start: `/tigerbeetle start --addresses=0.0.0.0:${TIGERBEETLE_PORT} ${FILE}`,
}

export interface Server {
  /** Where it is: a connection string, or addresses. */
  at: string
  version: string
  /** What it does before it says that a write is done. */
  durability: string
  replicas: string
  stop(): Promise<void>
}

/** The images docker-compose.yml names, so that each is pinned in one place. */
function image(name: string): string {
  const compose = readFileSync(
    fileURLToPath(new URL('../../docker-compose.yml', import.meta.url)),
    'utf8'
  )
  return new RegExp(`image: (\\S*${name}\\S*)`).exec(compose)![1]
}

export async function startPostgres(given?: string): Promise<Server> {
  const container = given
    ? undefined
    : await new PostgreSqlContainer(image('postgres'))
        // Its own defaults, which wait for the disk. In the container's own
        // layer, as the file of TigerBeetle is, and not in a volume
        .withCommand(['postgres'])
        .withEnvironment({ PGDATA: '/bench' })
        .start()
  const at = given ?? container!.getConnectionUri()
  const { rows } = await onServer(at, (client) =>
    client.query<Record<string, string>>(`
      SELECT current_setting('server_version') AS version,
             (SELECT count(*) FROM pg_stat_replication) AS standbys,
             concat_ws(', ',
               'fsync ' || current_setting('fsync'),
               'synchronous_commit ' || current_setting('synchronous_commit'),
               'full_page_writes ' || current_setting('full_page_writes'),
               'wal_sync_method ' || current_setting('wal_sync_method')
             ) AS durability`)
  )
  const [{ version, standbys, durability }] = rows
  return {
    at,
    version,
    durability,
    replicas: `1 server, ${standbys} standbys`,
    stop: async () => void (await container?.stop()),
  }
}

export async function startTigerBeetle(given?: string): Promise<Server> {
  const replicas = (count: number) =>
    `${count} ${count === 1 ? 'replica' : 'replicas'}`
  if (given) {
    return {
      at: given,
      version: 'version not known, a client cannot ask',
      durability:
        'How it writes is not known either. Do not start it with --development',
      replicas: replicas(given.split(',').length),
      stop: async () => {},
    }
  }
  const log: string[] = []
  const container = await new GenericContainer(image('tigerbeetle'))
    // Docker's own profile blocks io_uring, which it cannot run without
    .withSecurityOpt('seccomp=unconfined')
    // It keeps its memory out of the swap, which macOS and some Linux
    // machines allow only with this
    .withAddedCapabilities('IPC_LOCK')
    // One that ends at once is gone before its log is read, so one that fails
    // stays a moment
    .withEntrypoint(['tini', '-g', '--', 'sh', '-c'])
    .withCommand([
      `mkdir -p /bench && ${TIGERBEETLE.format} && ${TIGERBEETLE.start} || sleep 5`,
    ])
    .withExposedPorts(TIGERBEETLE_PORT)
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
    at: `127.0.0.1:${container.getMappedPort(TIGERBEETLE_PORT)}`,
    version: /:([\d.]+)@/.exec(image('tigerbeetle'))![1],
    durability: `Each request is on disk before its answer (O_DIRECT, O_DSYNC), and no setting changes that. Started with ${TIGERBEETLE.start}`,
    replicas: replicas(1),
    stop: async () => void (await container.stop()),
  }
}

/** Runs one thing on the server that `url` names, in the database it names. */
async function onServer<T>(
  url: string,
  work: (client: Client) => Promise<T>
): Promise<T> {
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/**
 * A new database on that server, with a name nobody has. It is the only kind
 * the benchmark writes to, and the only kind it drops.
 */
export async function makeDatabase(server: Server) {
  const name = `ledger_bench_${randomBytes(6).toString('hex')}`
  await onServer(server.at, (client) =>
    client.query(`CREATE DATABASE "${name}"`)
  )
  const url = new URL(server.at)
  url.pathname = `/${name}`
  return {
    url: url.toString(),
    drop: () =>
      onServer(server.at, (client) =>
        client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      ),
  }
}

/**
 * The value at a place from 0 to 1 once they are sorted, by default the
 * median. Between two values it takes their part of each.
 */
export function valueAt(values: readonly number[], place = 0.5): number {
  const sorted = values.toSorted((a, b) => a - b)
  const at = (sorted.length - 1) * place
  const below = sorted[Math.floor(at)]
  return below + (sorted[Math.ceil(at)] - below) * (at % 1)
}
