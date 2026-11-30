import 'server-only'

import type { Db, Tx } from './client'

/**
 * Runs `read` in one transaction that sees the database at one moment:
 * REPEATABLE READ, and READ ONLY.
 *
 * A detail screen reads a record and then its moves, its fills or its
 * transitions. Read on their own, a move that commits between the two
 * queries shows up in one and not the other, and the card contradicts
 * its own timeline: a pill that says "In progress" above a step that
 * says the conversion did not go through. Every query inside `read`
 * sees the same snapshot, so the parts of one answer always agree.
 *
 * Read only, so a read that writes by mistake fails instead of taking
 * locks. A snapshot read never waits for a writer, and a writer never
 * waits for it.
 *
 *     const view = await readSnapshot(db, async (tx) => {
 *       const order = await orderOf(tx, id)
 *       const fills = await fillsOf(tx, id)
 *       const moves = await timelineOf(tx, ORDER_AGGREGATE, id)
 *       return { order, fills, moves }
 *     })
 */
export function readSnapshot<T>(
  db: Db,
  read: (tx: Tx) => Promise<T>
): Promise<T> {
  return db.transaction(read, {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  })
}
