import { randomUUID } from 'node:crypto'
import { inject } from 'vitest'

/**
 * The run's TigerBeetle, for one test file, or null when the run did not
 * ask for one (tigerbeetle.global.ts):
 *
 *   describe.skipIf(!tigerBeetleInfo)('...', () => {
 */
export const tigerBeetleInfo = inject('tigerBeetle')

/**
 * The files share that TigerBeetle, and nothing in it can be deleted. So
 * each has a namespace of its own: ids made in one are never those of
 * another, and a query that asks for its namespaceTag finds only its own
 * records.
 */
export const testNamespace = randomUUID()
