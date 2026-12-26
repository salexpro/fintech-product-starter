import { drizzle } from 'drizzle-orm/node-postgres'

import type { Db } from '~server/db/client'
import * as schema from '~server/db/schema'
import type { TestDb } from '~test/setup/test-db'

/** A step of a plan, as `explain (analyze, format json)` writes it. */
interface PlanNode {
  'Relation Name'?: string
  'Index Name'?: string
  'Actual Rows': number
  'Actual Loops': number
  'Rows Removed by Filter'?: number
  Plans?: PlanNode[]
}
const stepsOf = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(stepsOf),
]

/** A table a query read: by which index, and how many of its rows it met. */
export interface Scan {
  table: string
  /** Undefined when the whole table is read. */
  index: string | undefined
  rows: number
}

async function planOf(
  t: TestDb,
  { query, params }: { query: string; params: unknown[] },
  asIfLarge: boolean
): Promise<PlanNode> {
  const client = await t.pool.connect()
  try {
    await client.query('begin')
    if (asIfLarge) await client.query('set local enable_seqscan = off')
    const { rows } = await client.query<{
      'QUERY PLAN': [{ Plan: PlanNode }]
    }>(`explain (analyze, format json) ${query}`, params)
    return rows[0]['QUERY PLAN'][0].Plan
  } finally {
    await client.query('rollback')
    client.release()
  }
}

/**
 * What Postgres reads for the one query of `read` that has `part` in its
 * text, by table. It runs the query again to count.
 *
 * With `asIfLarge` it never reads the whole of a table. In a test they are
 * small, and that is often the cheapest.
 */
export async function scansOf(
  t: TestDb,
  read: (db: Db) => Promise<unknown>,
  part: string,
  { asIfLarge = false } = {}
): Promise<Scan[]> {
  const sent: { query: string; params: unknown[] }[] = []
  await read(
    drizzle(t.pool, {
      schema,
      logger: {
        logQuery: (query, params) => void sent.push({ query, params }),
      },
    }) as Db
  )
  const [asked, ...more] = sent.filter(({ query }) => query.includes(part))
  if (!asked || more.length > 0) {
    throw new Error(`${more.length + (asked ? 1 : 0)} queries have ${part}`)
  }
  return stepsOf(await planOf(t, asked, asIfLarge))
    .flatMap((step): Scan[] => {
      const table = step['Relation Name']
      if (!table) return []
      return [
        {
          table,
          // A bitmap scan has its index one step further down
          index: step['Index Name'] ?? step.Plans?.[0]?.['Index Name'],
          rows:
            (step['Actual Rows'] + (step['Rows Removed by Filter'] ?? 0)) *
            step['Actual Loops'],
        },
      ]
    })
    .toSorted((a, b) => a.table.localeCompare(b.table))
}
